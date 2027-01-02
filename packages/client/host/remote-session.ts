import {
  CHANNEL_MESSAGE_CHARS,
  type Channel,
  ChannelClosed,
} from '@conduit/protocol/network/channel';
import {
  TERMINAL_INPUT_CHARS,
  type TerminalSubmitStatus,
  terminalDown,
  terminalUp,
  workbenchDown,
} from '@conduit/protocol/network/channel-messages';
import {
  FOLDER_REPLY_MS,
  FOLDER_SEARCH,
  folderEntry,
  folderError,
  folderListing,
} from '@conduit/protocol/network/folders';
import type { NetworkPeer } from '@conduit/protocol/network/peer';
import {
  lineEnd,
  type NetworkErrorCode,
  type NetworkResult,
  networkFailure,
  sessionId,
} from '@conduit/protocol/network/result';
import * as z from '@conduit/protocol/zod-mini';
import { isCountedInput } from '@conduit/workspace/conduit-mcp/draft-input';
import type { HostCallName, HostCalls } from '@conduit/workspace/contracts/client-host';
import { type FindReply, type FindRequest, findReply } from '@conduit/workspace/contracts/find';
import { givenArguments } from '@conduit/workspace/contracts/given-arguments';
import { EMIT_RULES, HOST_RULES } from '@conduit/workspace/contracts/host-rules';
import { linksReplaced } from '@conduit/workspace/contracts/links-replaced';
import type { ConfigReply } from '@conduit/workspace/contracts/machine-config';
import type { PermissionReply } from '@conduit/workspace/contracts/machine-permissions';
import {
  type MachineSettings,
  machineSettings,
  runningUpdate,
} from '@conduit/workspace/contracts/machine-settings';
import { awaited } from '@conduit/workspace/contracts/no-answer';
import { sentBy } from '@conduit/workspace/contracts/sent-by';
import { reviewWriteId } from '@conduit/workspace/contracts/workbench-replies';
import type { HostToWebview, WebviewToHost } from '@conduit/workspace/protocol';
import { CLOUD_UNREACHABLE } from './cloud-strings';
import { comesInParts, createFileParts } from './file-parts';
import { asRead } from './file-reads';
import { createReplies, promised } from './reply';
import { watchWindowFocus } from './window-focus';

export type RemotePeer = Pick<NetworkPeer, 'open' | 'onState' | 'onEvent' | 'state'>;
export type TerminalEvent =
  | ReturnType<typeof terminalDown.parse>
  | { t: 'submit-ready'; ready: boolean }
  | LocalTerminalEvent;
/** What happened to the keys typed here. It says nothing about the machine. */
export type LocalTerminalEvent =
  /** Typed here, and the machine never said it took it. */
  | { t: 'unsent'; data: string }
  /** Typed here just now. `seq` only ever grows. */
  | { t: 'typing'; data: string; seq: number }
  /** The machine took everything typed up to `seq`. */
  | { t: 'typed'; seq: number };
type Pending = {
  progress(): void;
  /** No answer will come. */
  lost(code: NetworkErrorCode): void;
  resolve(value: unknown): void;
  reject(error: ChannelClosed): void;
};
/** What a person asked for just before the line dropped, without a sign that the machine did it. */
export type Unsure = 'action' | 'read' | null;
/** Of a message that is too long, the other side keeps only the start. Its refusal needs the number. */
function numbered(message: WebviewToHost) {
  if (!('requestId' in message) || message.requestId === undefined) return message;
  const { type, requestId, ...rest } = message;
  return { type, requestId, ...rest };
}
export const UNKNOWN = 'The connection was lost. What you did last may not have arrived.';
/** The machine may have done it: the call had left. */
export class Unanswered extends ChannelClosed {}
/** Nobody waits longer for the answer to something they did. */
const PROMISE_MS = 30_000;
/** A search that takes longer to get through is no longer waited for. */
const FIND_MS = 5000;
export const STOPPED_SEARCH: FindReply = { hits: [], end: 'stopped', skipped: 0 };
/** For a file that opens in parts: several are on their way at once, and share a slow line. A download shows its own wait. */
const PART_MS = 120_000;
/** How long an image waits for the list of agents, which says whether this machine serves files in parts. */
const LIST_MS = 2000;
export const READING = new Set<string>(['list', 'view', 'files.read']);
/**
 * `mcp:markRead` is not among them: this computer's engine takes it, and a remote one that doesn't say
 * `quiets` answers it with "Unknown workbench request", so nothing is marked there.
 */
const QUIETING = new Set<string>([
  'mcp:markAllRead',
  'mcp:dismissItems',
  'attention:seen',
  'attention:quiet',
]);
type Typed = { data: string; seq: number; sent: boolean };
/** Of the channel's window, so a key held down leaves room for a resize or for giving up control. */
const KEYS_IN_FLIGHT = 4;
let keystrokes = 0;
/** Terminals whose failure is written already: retries against a machine that stays away add nothing. */
const failedTerminals = new Map<string, NetworkErrorCode>();
/**
 * Keys that mean the same in one message as in several. Enter is not one: agents take text that
 * arrives together with it for a paste, and don't send it.
 */
const JOINED = ['[^\\p{Cc}]+', '\\x7f+', '(?:\\x1b[\\[O][A-D])+'].map(
  (kind) => new RegExp(`^${kind}$`, 'u'),
);
function joins(before: string, data: string) {
  return (
    before.length + data.length <= TERMINAL_INPUT_CHARS &&
    JOINED.some((kind) => kind.test(before) && kind.test(data))
  );
}
/** The shape of `log` in `../log`, which can't be imported here: it imports the bridge. */
export type TerminalLog = Record<
  'info' | 'warn' | 'debug',
  (scope: string, message: string, data: Record<string, unknown>) => void
>;
/** `opening`: it never came about. `channel`: it ended under way. `here`: this window let go of it. */
type EndedBy = 'opening' | 'channel' | 'here';
type Sink = {
  log?: TerminalLog;
  left?(message: WebviewToHost, connection: string): void;
  emit(message: HostToWebview): void;
  /** Part of a file has come, the whole is still on its way. */
  progress?(path: string): void;
  loaded?(path: string, bytes: { loaded: number; size: number } | null): void;
  owner(): boolean;
  workbench(ready: boolean, code?: NetworkErrorCode, unsure?: Unsure): void;
  end(code: NetworkErrorCode, unsure: Unsure): void;
  terminal(id: string, event: Exclude<TerminalEvent, LocalTerminalEvent>): void;
  typing(id: string, event: LocalTerminalEvent): void;
};
function failure(error: unknown) {
  return error instanceof ChannelClosed ? (error.code ?? 'machine_offline') : 'invalid';
}

function terminalEnded(
  log: TerminalLog | undefined,
  machine: string,
  id: string,
  code: NetworkErrorCode | null,
  connectionId?: string,
) {
  const data = { sessionId: sessionId.safeParse(id).data, connectionId, result: code ?? 'done' };
  if (!code) return log?.info('network', 'A terminal on another machine closed', data);
  const key = `${machine}/${id}`;
  const level = failedTerminals.get(key) === code ? 'debug' : 'warn';
  failedTerminals.set(key, code);
  log?.[level]('network', 'A terminal on another machine failed', data);
}

export function createRemoteSession(machine: string, peer: RemotePeer, sink: Sink) {
  const unconfirmed = new Map<string, Set<Typed>>();
  const replies = createReplies();
  const pending = new Map<string, Pending>();
  const terminals = new Map<string, Promise<Channel>>();
  const attached = new Map<string, Channel>();
  const submits = new Map<Channel, Set<number>>();
  let workbench: Channel | undefined;
  let rpc: Promise<Channel> | undefined;
  let stopped: NetworkErrorCode | undefined;
  /** Written once: retries against a machine that stays away add nothing. */
  let lastLoss: NetworkErrorCode | undefined;
  let supportsSubmit: boolean | undefined;
  let readsAhead = false;
  let quiets = false;
  /** Unknown until the machine sent its state on this connection. */
  let finds: boolean | undefined;
  const awaitingState = new Set<(error?: ChannelClosed) => void>();
  function stateKnown(error?: ChannelClosed) {
    for (const done of [...awaitingState]) done(error);
  }
  let readsAsked = false;
  const stamped = <T extends WebviewToHost>(message: T) => (readsAsked ? asRead(message) : message);
  const fileParts = createFileParts({
    read: (request) => invoke('readFileChunk', [request], PART_MS),
    progress: (path) => sink.progress?.(path),
    loaded: (path, bytes) => sink.loaded?.(path, bytes),
    done: (message) => sink.emit(message),
    whole: (path, auto) =>
      send({ post: stamped({ type: 'readFile', path, ...(auto && { auto }) }) }),
  });
  type ReadFile = Extract<WebviewToHost, { type: 'readFile' }>;
  /** Images asked for on a new connection before its list came. Null once it has, or when none is on its way. */
  let early: ReadFile[] | null = null;
  let listLate: ReturnType<typeof setTimeout> | undefined;
  function forgetEarly() {
    clearTimeout(listLate);
    early = null;
  }
  function release() {
    const messages = early ?? [];
    forgetEarly();
    for (const message of messages) post(message);
  }
  let unwatchFocus: (() => void) | undefined;
  function forgetWindow() {
    unwatchFocus?.();
    unwatchFocus = undefined;
  }
  const presses = new Set<{
    at: number;
    reads: boolean;
    answer: readonly string[];
    arrived: boolean;
  }>();
  function unsure(): Unsure {
    let result: Unsure = null;
    for (const { at, reads, arrived } of presses) {
      if (arrived && Date.now() - at > PROMISE_MS) continue;
      if (!reads) result = 'action';
      else result ??= 'read';
    }
    presses.clear();
    return result;
  }
  /** What a person did and has not left yet. */
  const waiting = new Set<WebviewToHost>();
  // A read that a view waits for fails there, and a launch is sent again.
  const isPress = (post: WebviewToHost) =>
    sentBy(post) === 'person' &&
    reviewWriteId(post) === undefined &&
    !awaited(post) &&
    !(post.type === 'openRepo' && post.requestId !== undefined);
  function pressed(post: WebviewToHost) {
    if (!isPress(post)) return null;
    const rule = HOST_RULES[post.type];
    const reads = rule.owner === 'engine' && READING.has(rule.action);
    const press = { at: Date.now(), reads, answer: promised(post), arrived: false };
    presses.add(press);
    return press;
  }
  const replySubmit = (requestId: number, status: TerminalSubmitStatus) =>
    sink.emit({ type: 'term:submitted', requestId, status });
  function settleSubmit(channel: Channel, requestId: number, status: TerminalSubmitStatus) {
    const requests = submits.get(channel);
    if (!requests?.delete(requestId)) return;
    if (!requests.size) submits.delete(channel);
    replySubmit(requestId, status);
  }
  function lostSubmits(channel: Channel) {
    for (const requestId of submits.get(channel) ?? []) settleSubmit(channel, requestId, 'unknown');
  }
  function close(code: NetworkErrorCode, by: EndedBy = 'here') {
    if (stopped) return;
    stopped = code;
    const refused = code === 'no_access' || code === 'remote_off';
    sink.log?.[refused ? 'warn' : 'info']('network', 'The connection to another machine ended', {
      connectionId: workbench?.connectionId,
      result: code,
      by,
    });
    forgetWindow();
    stateKnown(new ChannelClosed(code));
    forgetEarly();
    fileParts.clear();
    for (const call of pending.values()) call.lost(code);
    replies.clear();
    terminals.clear();
    // A machine's own no can pass, and then the keys that never arrived are still the person's.
    if (by === 'here' && (code === 'signed_out' || code === 'no_access')) unconfirmed.clear();
    for (const channel of attached.values()) {
      lostSubmits(channel);
      channel.close(code);
    }
    attached.clear();
    workbench?.close(code);
    // What never left did not happen: that is known, unlike the fate of an action that had left.
    sink.end(code, unsure() ?? (waiting.size ? 'read' : null));
    waiting.clear();
  }
  function receive(body: string) {
    const reply = workbenchDown.parse(JSON.parse(body));
    if ('message' in reply) {
      const msg = reply.message;
      if (
        !msg ||
        typeof msg !== 'object' ||
        !('type' in msg) ||
        typeof msg.type !== 'string' ||
        !Object.hasOwn(EMIT_RULES, msg.type)
      )
        throw Error('Invalid event');
      const event = msg as HostToWebview;
      const { to } = EMIT_RULES[event.type];
      if (to === 'shell' || to === 'removed') throw Error('Forbidden event');
      if (to === 'owner' && !sink.owner()) return;
      if (
        event.type === 'state' &&
        (!Array.isArray(event.sessions) ||
          event.sessions.some((s) => !s || typeof s.id !== 'string' || !s.id))
      )
        throw Error('Invalid state');
      if (event.type === 'state' && supportsSubmit === undefined) {
        supportsSubmit = event.terminalSubmit === true;
        for (const id of attached.keys()) sink.terminal(id, { t: 'submit-ready', ready: true });
      }
      if (event.type === 'state') {
        readsAhead = event.readsAhead === true;
        quiets = event.quiets === true;
        finds = event.finds === true;
        stateKnown();
        readsAsked = event.readsAsked === true;
        fileParts.allow(event.fileParts);
        release();
      }
      if (event.type === 'state' && event.windowFocus === true)
        unwatchFocus ??= watchWindowFocus((focused) => post({ type: 'window:focus', focused }));
      if (to === 'reply' && !replies.accept(event)) return;
      if ('requestId' in event) {
        const answer = JSON.stringify([event.type, event.requestId]);
        for (const press of presses) if (press.answer.includes(answer)) presses.delete(press);
      }
      if (event.type === 'fileContent' && fileParts.take(event)) return;
      sink.emit(event);
    } else {
      const call = pending.get(reply.id);
      if (reply.ok) call?.resolve(reply.value);
      else call?.reject(new ChannelClosed(reply.error));
    }
  }
  function disconnected(
    opening: Promise<Channel>,
    said: NetworkErrorCode,
    by: Exclude<EndedBy, 'here'>,
  ) {
    if (stopped || opening !== rpc) return;
    const code = lineEnd(said);
    if (code === 'no_access' || code === 'remote_off') return close(code, by);
    sink.log?.[lastLoss === said ? 'debug' : 'warn'](
      'network',
      'The connection to another machine was lost',
      { connectionId: workbench?.connectionId, result: said, by },
    );
    lastLoss = said;
    rpc = undefined;
    supportsSubmit = undefined;
    readsAhead = false;
    quiets = false;
    finds = undefined;
    stateKnown(new ChannelClosed(code));
    readsAsked = false;
    fileParts.clear();
    forgetEarly();
    forgetWindow();
    for (const id of attached.keys()) sink.terminal(id, { t: 'submit-ready', ready: false });
    const old = workbench;
    workbench = undefined;
    old?.close(code);
    for (const call of pending.values()) call.lost(code);
    replies.clear();
    sink.workbench(false, code, unsure());
  }
  function connect() {
    if (rpc) return rpc;
    const opening = peer.open(machine, 'rpc', 'workbench').then((ch) => {
      if (stopped || rpc !== opening) {
        ch.close(stopped);
        return ch;
      }
      workbench = ch;
      ch.onClose((code) => disconnected(opening, code ?? 'machine_offline', 'channel'));
      // Opening a channel does not mean the engine has accepted the workbench.
      let confirmed = false;
      ch.onMessage((body) => {
        if (workbench !== ch) return;
        receive(body);
        if (!confirmed && workbench === ch) {
          confirmed = true;
          lastLoss = undefined;
          sink.workbench(true);
        }
      });
      return ch;
    });
    rpc = opening;
    void opening.catch((error) => disconnected(opening, failure(error), 'opening'));
    return opening;
  }
  function send(payload: unknown, id?: string, post?: WebviewToHost) {
    if (stopped) return;
    function report(code: NetworkErrorCode) {
      if (id) pending.get(id)?.reject(new ChannelClosed(code));
      else if (post && sentBy(post) !== 'app' && !awaited(post)) {
        const review = reviewWriteId(post);
        if (review === undefined) sink.emit({ type: 'error', message: reason(code) });
        else if (code === 'limit' || code === 'invalid')
          sink.emit({
            type: 'review:writeResult',
            requestId: review,
            status: 'failed',
            message: reason(code),
          });
        else if (code === 'no_access' || code === 'remote_off')
          sink.emit({
            type: 'review:writeResult',
            requestId: review,
            status: 'refused',
            message: reason(code),
          });
      }
    }
    const body = JSON.stringify(payload);
    if (body.length > CHANNEL_MESSAGE_CHARS) return report('limit');
    const opening = connect();
    let press: ReturnType<typeof pressed> = null;
    if (post && isPress(post)) waiting.add(post);
    void opening
      .then(async (ch) => {
        if (post) waiting.delete(post);
        if (stopped || (id && !pending.has(id))) return;
        if (workbench !== ch) return report('machine_offline');
        if (post) {
          replies.sent(post);
          press = pressed(post);
        }
        const sending = ch.send(body);
        if (post) sink.left?.(post, ch.connectionId);
        if (id) pending.get(id)?.progress();
        // Settles once the machine is done with the message, or has taken it on.
        await sending;
        if (id) pending.get(id)?.progress();
        if (press?.answer.length) press.arrived = true;
        else if (press) presses.delete(press);
      })
      .catch((error) => {
        if (stopped) return;
        if (post) waiting.delete(post);
        const code = failure(error);
        // The drop itself says what became of a press that had left.
        if (!press || code === 'limit') report(code);
        if (press && code === 'limit') presses.delete(press);
        if (code !== 'limit') disconnected(opening, code, 'channel');
      });
  }
  /** A machine sends its state only once something is asked of it. Every version answers this, for anyone. */
  function firstState(until: Promise<never>): Promise<void> {
    if (finds !== undefined) return Promise.resolve();
    let done: (error?: ChannelClosed) => void = () => {};
    const state = new Promise<void>((resolve, reject) => {
      done = (error) => (error ? reject(error) : resolve());
      awaitingState.add(done);
    });
    const unanswered = request('lsp:statusSnapshot', [{ type: 'lsp:statusSnapshot' }]).then(
      // The state may still be on its way behind the answer.
      () => state,
    );
    return Promise.race([state, unanswered, until]).finally(() => awaitingState.delete(done));
  }
  /** Searches that wait for the first state. One that is stopped meanwhile is never sent. */
  const unsentSearches = new Set<string>();
  async function find(args: unknown[]): Promise<unknown> {
    const { do: op, id } = args[0] as FindRequest;
    if (op === 'stop') unsentSearches.delete(id);
    // Where no search was let through there is none to stop.
    if (op === 'stop' && !finds) return STOPPED_SEARCH;
    if (op === 'start') unsentSearches.add(id);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new ChannelClosed('timeout')), FIND_MS);
    });
    try {
      await firstState(late);
      if (!finds) throw new ChannelClosed('machine_needs_update');
      if (op === 'start' && !unsentSearches.delete(id)) return STOPPED_SEARCH;
      return await Promise.race([request('find', args), late]);
    } finally {
      clearTimeout(timer);
      if (op === 'start') unsentSearches.delete(id);
    }
  }
  function invoke<T>(call: HostCallName, args: unknown[], longest = 30_000): Promise<T> {
    if (stopped) return Promise.reject(new ChannelClosed(stopped));
    if (call === 'find') return find(args) as Promise<T>;
    // Nobody asked for a tree, so it neither opens a connection nor waits for one.
    if (call === 'readTree' && !readsAhead)
      return Promise.reject(new ChannelClosed('machine_needs_update'));
    return request<T>(call, args, longest);
  }
  function request<T>(call: HostCallName, args: unknown[], longest = PROMISE_MS): Promise<T> {
    const id = crypto.randomUUID();
    return new Promise<T>((resolve, reject) => {
      const delay =
        call === 'folders.search'
          ? FOLDER_SEARCH.ms + 2000
          : call.startsWith('folders.')
            ? FOLDER_REPLY_MS
            : longest;
      let left = false;
      const timeout = () => pending.get(id)?.lost('timeout');
      let timer = setTimeout(timeout, delay);
      function finish() {
        clearTimeout(timer);
        pending.delete(id);
      }
      pending.set(id, {
        progress() {
          left = true;
          if (call === 'folders.search' || call === 'upload' || call === 'pasteFiles') {
            clearTimeout(timer);
            timer = setTimeout(timeout, delay);
          }
        },
        lost(code) {
          finish();
          reject(left ? new Unanswered(code) : new ChannelClosed(code));
        },
        resolve(value) {
          finish();
          resolve(value as T);
        },
        reject(error) {
          finish();
          reject(error);
        },
      });
      send({ id, call, args: givenArguments(args) }, id);
    });
  }
  function post(message: WebviewToHost) {
    if (stopped) return;
    if (message.type === 'readDiff' && message.maxBytes !== undefined && !readsAhead) return;
    // A machine without `find` has nothing to forget, and doesn't know the message.
    if (message.type === 'term:cleared' && !finds) return;
    if (QUIETING.has(message.type) && !quiets) {
      // The one of them somebody waits on an answer to.
      if (message.type === 'mcp:markAllRead')
        sink.emit({
          type: 'mcp:markAllReadResult',
          requestId: message.requestId,
          ok: false,
          ids: [],
        });
      return;
    }
    if (message.type === 'visible' && supportsSubmit === undefined) early ??= [];
    if (message.type === 'watchFiles') {
      fileParts.tabs(message.paths);
      early &&= early.filter(({ path, auto }) => auto || message.paths.includes(path));
    }
    const opens = message.type === 'readFile' && message.requestId === undefined;
    if (opens && early && comesInParts(message.path)) {
      if (!early.length) listLate = setTimeout(release, LIST_MS);
      early.push(message);
      return;
    }
    if (opens && fileParts.opens(message.path, message.auto))
      return send({ post: stamped({ ...message, parts: true }) }, undefined, message);
    if (
      !message.type.startsWith('term:') ||
      message.type === 'term:facts' ||
      message.type === 'term:cleared'
    )
      return send({ post: numbered(stamped(message)) }, undefined, message);
    if (!('sessionId' in message) || !message.sessionId) return;
    const id = message.sessionId;

    if (message.type === 'term:dispose' || message.type === 'term:start') {
      terminals.delete(id);
      // A closed terminal's text goes with it; a restarted one keeps what it was owed.
      if (message.type === 'term:dispose') unconfirmed.delete(id);
      const old = attached.get(id);
      attached.delete(id);
      if (old) {
        lostSubmits(old);
        old.close();
      }
    }
    if (message.type === 'term:start') {
      const { cols, rows } = message;
      const opening = peer.open(machine, 'terminal', id);
      terminals.set(id, opening);
      let size = { cols, rows };
      let owner: 'you' | 'other' | 'none' = 'none';
      const emitSize = () =>
        sink.emit({ type: 'term:size', sessionId: id, size, owner: { owner, name: null } });
      void opening
        .then((ch) => {
          if (terminals.get(id) !== opening) return ch.close();
          attached.set(id, ch);
          sink.terminal(id, { t: 'submit-ready', ready: supportsSubmit !== undefined });
          ch.onClose((code) => {
            terminalEnded(sink.log, machine, id, code, ch.connectionId);
            lostSubmits(ch);
            if (code === 'session_ended') unconfirmed.delete(id);
            if (attached.get(id) === ch) attached.delete(id);
            if (terminals.get(id) !== opening) return;
            terminals.delete(id);
            sink.terminal(id, { t: 'refused', error: lineEnd(code) });
          });
          if (terminals.get(id) !== opening) return;
          ch.onMessage((body) => {
            if (terminals.get(id) !== opening) return;
            const event = terminalDown.parse(JSON.parse(body));
            if (event.t === 'submitted') return settleSubmit(ch, event.requestId, event.status);
            if (
              event.t === 'ended' ||
              (event.t === 'refused' &&
                (event.error === 'no_access' || event.error === 'session_ended'))
            ) {
              lostSubmits(ch);
            }
            if (event.t === 'refused' && event.error === 'session_ended') unconfirmed.delete(id);
            sink.terminal(id, event);
            // The machine says so before it acknowledges the input it refused.
            if (event.t === 'refused' && event.error === 'controlled_by_other')
              for (const typed of [...(unconfirmed.get(id) ?? [])]) lost(id, typed);
            switch (event.t) {
              case 'control':
                owner = event.you ? 'you' : event.person ? 'other' : 'none';
                emitSize();
                break;
              case 'snapshot':
              case 'size':
                if (event.t === 'snapshot') {
                  failedTerminals.delete(`${machine}/${id}`);
                  sink.log?.info('network', 'A terminal on another machine attached', {
                    sessionId: sessionId.safeParse(id).data,
                    connectionId: ch.connectionId,
                  });
                }
                size = { cols: event.cols, rows: event.rows };
                emitSize();
                if (event.t === 'snapshot')
                  sink.emit({
                    type: 'term:data',
                    sessionId: id,
                    data: event.data,
                    replay: [{ length: event.data.length, geometry: size }],
                  });
                break;
              case 'output':
                sink.emit({ type: 'term:data', sessionId: id, data: event.data });
                break;
              case 'ended':
                sink.emit({ type: 'term:exit', sessionId: id, code: event.code ?? -1 });
                terminals.delete(id);
                ch.close();
                break;
              case 'refused':
                if (event.error === 'no_access' || event.error === 'session_ended') {
                  terminals.delete(id);
                  ch.close(event.error);
                }
            }
          });
          sink.left?.(message, ch.connectionId);
          return ch.send(JSON.stringify(terminalUp.parse({ t: 'attach', cols, rows })));
        })
        .catch((error) => {
          if (terminals.get(id) !== opening) return;
          // With a channel, its close says what became of it.
          if (!attached.has(id)) terminalEnded(sink.log, machine, id, failure(error));
          refuse(id, failure(error));
        });
    } else if (message.type === 'term:submit') {
      const { requestId, data } = message;
      const channel = attached.get(id);
      // A legacy Engine closes the terminal on an unknown frame. Its workbench state
      // advertises support before the client ever sends the frame.
      if (supportsSubmit === false) return replySubmit(requestId, 'needs_update');
      if (!channel || supportsSubmit !== true) return replySubmit(requestId, 'unavailable');
      const body = terminalUp.safeParse({ t: 'submit', requestId, data });
      if (!body.success) return replySubmit(requestId, 'unavailable');
      const pending = submits.get(channel) ?? new Set<number>();
      if (pending.has(requestId)) return;
      pending.add(requestId);
      submits.set(channel, pending);
      flush(id);
      // Behind the keys, which wait for the channel's promise too.
      void Promise.resolve(terminals.get(id))
        .then(() => channel.send(JSON.stringify(body.data)))
        .catch(() => settleSubmit(channel, requestId, 'unknown'));
    } else if (message.type === 'term:input' || message.type === 'term:resize') {
      if (message.type === 'term:resize')
        command(id, { t: 'resize', cols: message.cols, rows: message.rows });
      else {
        const { data } = message;
        for (let from = 0; from < data.length; ) {
          let end = Math.min(data.length, from + TERMINAL_INPUT_CHARS);
          if (end < data.length && /[\uD800-\uDBFF]/.test(data[end - 1])) end--;
          type(id, data.slice(from, end));
          from = end;
        }
      }
    }
  }
  /**
   * Keys stay here until the machine has handled them: a connection that dies takes what it was carrying with it,
   * and says nothing about which of it arrived. Never sent again by itself, or a line could run twice.
   */
  function type(id: string, data: string) {
    if (!isCountedInput(data)) return command(id, { t: 'input', data });
    const seq = ++keystrokes;
    sink.typing(id, { t: 'typing', data, seq });
    const last = held(id);
    if (last && joins(last.data, data)) {
      last.data += data;
      last.seq = seq;
      return;
    }
    flush(id);
    const typed = { data, seq, sent: false };
    const waiting = unconfirmed.get(id) ?? new Set();
    unconfirmed.set(id, waiting.add(typed));
    if (waiting.size <= KEYS_IN_FLIGHT || !joins(data, data)) flush(id);
  }
  /** The last keys, while they wait here for their turn. */
  function held(id: string) {
    const last = [...(unconfirmed.get(id) ?? [])].at(-1);
    return last?.sent ? undefined : last;
  }
  function flush(id: string) {
    const typed = held(id);
    if (!typed) return;
    typed.sent = true;
    terminal(id, { t: 'input', data: typed.data }, typed);
  }
  /** Anything but keys, in its place among them. */
  function command(id: string, body: unknown) {
    flush(id);
    terminal(id, body);
  }
  function confirmed(id: string, typed: Typed) {
    const waiting = unconfirmed.get(id);
    const found = waiting?.delete(typed) ?? false;
    if (!waiting?.size) unconfirmed.delete(id);
    return found;
  }
  /** With all that was typed before it and is still waiting, so the text keeps its order. */
  function lost(id: string, typed: Typed) {
    if (!unconfirmed.get(id)?.has(typed)) return;
    for (const earlier of [...(unconfirmed.get(id) ?? [])]) {
      confirmed(id, earlier);
      sink.typing(id, { t: 'unsent', data: earlier.data });
      if (earlier === typed) break;
    }
    // Nothing is under way any more that could bring its turn.
    const last = held(id);
    if (last && unconfirmed.get(id)?.size === 1) lost(id, last);
  }
  function refuse(id: string, code: NetworkErrorCode) {
    if (code === 'session_ended') unconfirmed.delete(id);
    terminals.delete(id);
    attached.get(id)?.close(code);
    sink.terminal(id, { t: 'refused', error: lineEnd(code) });
  }
  function terminal(id: string, body: unknown, typed: Typed | null = null) {
    const opening = terminals.get(id);
    if (!opening) {
      if (typed) lost(id, typed);
      return;
    }
    void opening
      .then(async (ch) => {
        if (terminals.get(id) !== opening) {
          if (typed) lost(id, typed);
          return;
        }
        await ch.send(JSON.stringify(terminalUp.parse(body)));
        if (typed && confirmed(id, typed)) {
          sink.typing(id, { t: 'typed', seq: typed.seq });
          flush(id);
        }
      })
      .catch((error) => {
        if (typed) lost(id, typed);
        if (terminals.get(id) === opening) refuse(id, failure(error));
      });
  }
  return {
    invoke,
    post,
    terminal: command,
    close: (code: NetworkErrorCode) => close(code),
    reconnect() {
      if (!stopped) void connect();
    },
  };
}

type Invoke = ReturnType<typeof createRemoteSession>['invoke'];
export function reason(code: NetworkErrorCode) {
  switch (code) {
    case 'signed_out':
      return 'You are signed out';
    case 'no_access':
      return 'You no longer have access';
    case 'session_ended':
      return 'This session is no longer available';
    case 'remote_off':
      return 'Remote access is off on that machine';
    case 'timeout':
      return 'The machine took too long to respond';
    case 'machine_needs_update':
      return 'Update Conduit on the other machine to reconnect.';
    case 'limit':
      return 'This request exceeds the allowed limit.';
    case 'controlled_by_other':
      return 'Someone else controls this terminal.';
    case 'cloud_unreachable':
      return CLOUD_UNREACHABLE;
    case 'invalid':
      return 'The machine could not complete the request';
    default:
      return 'The machine is offline';
  }
}
function validFolder(call: HostCallName, response: unknown) {
  if (call === 'folders.cancelSearch') return true;
  if (!response || typeof response !== 'object' || !('ok' in response)) return false;
  if (response.ok === false && 'error' in response)
    return (
      folderError.safeParse(response.error).success ||
      (call === 'folders.create' && (response.error === 'bad-name' || response.error === 'exists'))
    );
  if (response.ok !== true || !('value' in response)) return false;
  const v = response.value;
  if (!v || typeof v !== 'object') return false;
  switch (call) {
    case 'folders.list':
      return folderListing.safeParse(v).success;
    case 'folders.create':
      return folderEntry.safeParse(v).success;
    case 'folders.search':
      return (
        'matches' in v &&
        'truncated' in v &&
        typeof v.truncated === 'boolean' &&
        z.array(folderEntry).check(z.maxLength(FOLDER_SEARCH.results)).safeParse(v.matches).success
      );
    case 'folders.recent':
      return (
        'last' in v &&
        (v.last === null || typeof v.last === 'string') &&
        'recent' in v &&
        Array.isArray(v.recent) &&
        v.recent.every((p) => typeof p === 'string')
      );
    case 'folders.details':
      return (
        Array.isArray(v) &&
        v.length <= 64 &&
        v.every(
          (d) =>
            d &&
            typeof d.path === 'string' &&
            ['ok', 'denied', 'blocked'].includes(d.access) &&
            (typeof d.branch === 'string' || d.branch === null) &&
            Number.isSafeInteger(d.agents) &&
            d.agents >= 0,
        )
      );
    default:
      return false;
  }
}
export type LibraryInvoke = <T>(method: keyof HostCalls['library'], request: unknown) => Promise<T>;
export function createLibraryCalls(call: LibraryInvoke): HostCalls['library'] {
  return {
    status: (request) => call('status', request),
    folder: (request) => call('folder', request),
    connect: (request) => call('connect', request),
    disconnect: (request) => call('disconnect', request),
    locate: (request) => call('locate', request),
    resolveFolder: (request) => call('resolveFolder', request),
    preview: (request) => call('preview', request),
    confirm: (request) => call('confirm', request),
    compare: (request) => call('compare', request),
    folderCompare: (request) => call('folderCompare', request),
    resolve: (request) => call('resolve', request),
    off: (request) => call('off', request),
    discard: (request) => call('discard', request),
  };
}
const setUpReply = z.strictObject({ session: z.string().check(z.minLength(1), z.maxLength(128)) });
export function createRemoteCalls(raw: Invoke): HostCalls {
  async function machine<T>(
    call: HostCallName,
    args: unknown[],
    parse: (value: unknown) => NetworkResult<T>,
  ): Promise<NetworkResult<T>> {
    try {
      const response = await raw<unknown>(call, args);
      const failed = networkFailure.safeParse(response);
      if (failed.success) return failed.data;
      if (response && typeof response === 'object' && 'ok' in response && response.ok === true)
        return parse('value' in response ? response.value : undefined);
      return { ok: false, error: 'invalid' };
    } catch (error) {
      return { ok: false, error: failure(error) };
    }
  }
  function parsed<T>(schema: z.ZodMiniType<T>, value: unknown): NetworkResult<T> {
    const result = schema.safeParse(value);
    return result.success ? { ok: true, value: result.data } : { ok: false, error: 'invalid' };
  }
  const settings = (value: unknown) => parsed<MachineSettings>(machineSettings, value);
  const replaced = (value: unknown) => parsed(z.nullable(linksReplaced), value);
  async function invoke<T>(call: HostCallName, args: unknown[]): Promise<T> {
    try {
      return await raw<T>(call, args);
    } catch (error) {
      const message = reason(failure(error));
      if (call === 'previewOrigin' || call === 'pasteFiles' || call.startsWith('lsp:'))
        throw Error(message, { cause: error });
      return { ok: false, error: message } as T;
    }
  }
  async function ownerCall<T>(
    name: 'permissions' | 'config',
    op: unknown,
  ): Promise<T | { ok: false; error: 'peer_unreachable' | 'no_answer'; message: string }> {
    try {
      return await raw<T>(name, [op]);
    } catch (error) {
      const code = failure(error);
      if (!(error instanceof Unanswered))
        return { ok: false, error: 'peer_unreachable', message: reason(code) };
      return {
        ok: false,
        error: 'no_answer',
        message:
          code === 'machine_offline' || code === 'cloud_unreachable' ? UNKNOWN : reason(code),
      };
    }
  }
  async function folder<T>(call: HostCallName, args: unknown[]): Promise<T> {
    try {
      const response = await raw<T>(call, args);
      return validFolder(call, response) ? response : ({ ok: false, error: 'blocked' } as T);
    } catch (error) {
      if (!(error instanceof ChannelClosed)) throw error;
      if (call === 'folders.cancelSearch') return undefined as T;
      const code = error.code;
      return {
        ok: false,
        error: code === 'timeout' ? 'timeout' : code === 'no_access' ? 'denied' : 'offline',
      } as T;
    }
  }
  return {
    writeFile: (...args) => invoke('writeFile', args),
    gitAction: (...args) => invoke('gitAction', args),
    fsMutate: (...args) => invoke('fsMutate', args),
    fsMove: (...args) => invoke('fsMove', args),
    fsCopy: (...args) => invoke('fsCopy', args),
    async readFileChunk(...args) {
      try {
        return await raw('readFileChunk', args);
      } catch (error) {
        const why = failure(error);
        return {
          ok: false,
          code: why === 'no_access' || why === 'session_ended' ? 'access' : 'offline',
          error: reason(why),
        };
      }
    },
    async upload(...args) {
      try {
        return await raw('upload', args);
      } catch (error) {
        const why = failure(error);
        const code =
          why === 'no_access' || why === 'session_ended'
            ? 'access'
            : why === 'machine_offline' ||
                why === 'signed_out' ||
                why === 'cloud_unreachable' ||
                why === 'remote_off' ||
                why === 'timeout' ||
                why === 'machine_needs_update'
              ? 'offline'
              : undefined;
        return { ok: false, error: reason(why), code };
      }
    },
    readTree: (...args) => invoke('readTree', args),
    // Rejects, unlike the calls around it: the asker tells an old machine from an offline one by the code.
    async find(request) {
      const reply = findReply.safeParse(await raw('find', [request]));
      if (!reply.success) throw new ChannelClosed('invalid');
      return reply.data;
    },
    pasteFiles: (...args) => invoke('pasteFiles', args),
    previewOrigin: (...args) => invoke('previewOrigin', args),
    lsp: (...args) => invoke(args[0].type, args),
    library: createLibraryCalls((method, request) => raw(`library.${method}`, [request])),
    machine: {
      settings: () => machine('machine.settings', [], settings),
      change: (change) => machine('machine.change', [change], settings),
      update: (version) =>
        machine('machine.update', [version], (value) => parsed(z.optional(runningUpdate), value)),
      setUp: (request) => machine('machine.setUp', [request], (value) => parsed(setUpReply, value)),
    },
    linksReplaced: {
      get: () => machine('linksReplaced.get', [], replaced),
      dismiss: (id) => machine('linksReplaced.dismiss', [id], replaced),
    },
    permissions: (op) => ownerCall<PermissionReply>('permissions', op),
    config: (op) => ownerCall<ConfigReply>('config', op),
    folders: {
      list: (...args) => folder('folders.list', args),
      recent: () => folder('folders.recent', []),
      details: (...args) => folder('folders.details', args),
      create: (...args) => folder('folders.create', args),
      search: (...args) => folder('folders.search', args),
      cancelSearch: (...args) => folder('folders.cancelSearch', args),
    },
  };
}
