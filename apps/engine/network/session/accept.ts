import { ensureTrace, withTrace } from '@conduit/node-support/trace';
import type {
  AccessCheck,
  Principal,
  RemoteAction,
  Resource,
} from '@conduit/protocol/network/access';
import {
  type AcceptedChannel,
  type Channel,
  fileRequestBytes,
  fileRequestHeader as largeFile,
  engineInputBytes as limits,
} from '@conduit/protocol/network/channel';
import { channelName } from '@conduit/protocol/network/channel-messages';
import type { DeviceCertificate } from '@conduit/protocol/network/identity';
import type { NetworkErrorCode } from '@conduit/protocol/network/result';
import { JsonComplexityLimit, parseStrictJson } from '@conduit/protocol/strict-json';
import { machineChange } from '@conduit/workspace/contracts/machine-settings';
import * as z from 'zod';
import type { DomainLog } from '../../domain';
import { refusalFor } from '../../workbench/refusals';
import { type Frame, knownPost, postType, type Resolver, route, UnreadableCall } from './dispatch';
import { type AuditedRefusal, isAuditedRefusal, type RefusedAudit } from './refused-audit';
import { refusedStart } from './remote-starts';

/** A handler says nothing, or that it refused something worth recording. */
type Handled = Promise<void> | Promise<AuditedRefusal | undefined>;
type Files = 'owner' | 'filtered';
/** Part of `hold`, so that a handler that passes `hold` on passes this on too. */
export type Hold = ((work: Promise<unknown>) => void) & {
  sessions?: (of: readonly { session: string; action: RemoteAction }[]) => void;
};
export interface ChannelHandler {
  /**
   * Returns when its work is done, or gives `hold` the work that goes on: access is watched until all of it has settled,
   * and losing access closes the channel meanwhile. The next message waits until this returns, so a request that can be
   * cancelled has to hold its work. Only what a subscription or stream started goes on without it, until `dispose`.
   * Held work that resolves to false says a subscription was refused, so what it was to replace is still watched.
   *
   * Before an answer is sent, `hold.sessions` names what it holds something of, when the request did not name it.
   * Losing one of them then counts as losing the request.
   *
   * On an rpc channel an answer starts with its `id`. Each id is answered once, and what comes later is dropped.
   */
  handle(frame: Frame, who: Principal, files: Files, hold: Hold): Handled;
  restrict(): void;
  /** This call lost its access. Nobody reads its answer any more, so its work ends. */
  cancel?(id: string): void;
  dispose(reason: NetworkErrorCode | null): void;
}
export interface SessionStream extends Pick<ChannelHandler, 'restrict' | 'dispose'> {
  handle(frame: Frame, who: Principal): Handled;
}
/** Held work included. Longer than any client waits, so only a call that hangs gets this far. */
export const CALL_MS = 60_000;
/** How long the answer to turning remote access off may take to arrive. */
export const ANSWERING_MS = 5000;
export type NetworkLog = Pick<DomainLog, 'debug' | 'info' | 'warn'>;
/** An id that a peer chose is written only when it has this shape. */
const uuid = z.uuid();
const failedReply = /^\{"id":"[^"]{36}","ok":false(?:,"error":"([a-z_]{1,40})")?/;
interface Deps {
  log?: NetworkLog;
  machine: string;
  access: AccessCheck & {
    blocked(device: string): NetworkErrorCode | null;
    reaches(who: Principal): boolean;
  };
  /** A post that nobody waits for was refused. Told once for each type on a channel. */
  dropped(type: string): void;
  resolve: Resolver;
  refusedAudit?: RefusedAudit;
  open(
    channel: Pick<Channel, 'name' | 'kind' | 'send' | 'close'>,
    who: Principal,
    files: Files,
  ): ChannelHandler;
}
const GUARDS_MAX = 4096;
/** Reading a message this long takes a while, and checking it another. */
const LONG_CHARS = 256 * 1024;
const breathe = () => new Promise<void>((resolve) => setImmediate(resolve));
/** Brackets and commas outside strings: room for a Git action on 40,000 paths. */
const STRUCTURE_MAX = 65536;
// The workbench multiplexes sessions. Resolve the real path or folder through
// the normal router before letting a large string reach the JSON parser.
function metadata(body: string) {
  // As long as the longest Windows path. What stays may be as big as an ordinary message.
  const longest = 32768;
  const max = limits.rpc;
  let text = '',
    start = 0;
  for (let i = 0; i < body.length; i++) {
    if (text.length + i - start > max) return null;
    if (body[i] !== '"') continue;
    const quote = i++;
    while (i < body.length && body[i] !== '"') {
      if (body[i] === '\\') i++;
      i++;
    }
    if (i >= body.length) return null;
    if (i - quote > longest) {
      text += `${body.slice(start, quote)}""`;
      start = i + 1;
    }
  }
  return parseStrictJson(text + body.slice(start), max, STRUCTURE_MAX);
}
function budget(deps: Deps, from: DeviceCertificate, channel: Channel, body: string) {
  const limit = limits[channel.kind];
  if (
    channel.kind !== 'rpc' ||
    channel.name !== 'workbench' ||
    from.kind !== 'client' ||
    body.length > fileRequestBytes ||
    Buffer.byteLength(body) <= limit ||
    !largeFile.test(body.slice(0, 128))
  )
    return limit;
  try {
    const request = route(deps.machine, from, channel, metadata(body), deps.resolve);
    if (
      request?.resources?.length &&
      request.resources.every(
        (resource) =>
          resource.kind === 'session' &&
          resource.machine === deps.machine &&
          deps.access.decide(request.who, request.action, resource).ok,
      )
    )
      return fileRequestBytes;
  } catch {
    // Invalid or oversized metadata cannot request a larger budget.
  }
  return limit;
}
/** Agents read these. */
const refusals: Partial<Record<NetworkErrorCode, string>> = {
  no_access: 'You have no access to that on this machine.',
  timeout:
    'The machine is taking too long to answer. The call may still finish, so check before you try again.',
  limit: 'That is too much for one call.',
  invalid: 'The machine could not carry out this call.',
  stale: 'The machine has lost contact with Conduit Cloud. Try again shortly.',
  remote_off: 'Remote access is off on that machine.',
};
/** An rpc message or answer that belongs to a request says so first. */
const withId = /^\{"id":"([a-fA-F0-9-]{36})"/;
const idOf = (text: string) => withId.exec(text.slice(0, 64))?.[1];

type Guard = { who: Principal; action: RemoteAction; resource: Resource; files: Files };
type Request = {
  frame: Frame;
  guards: Guard[];
  who: Principal;
  action: RemoteAction;
  target?: Resource;
  since?: number;
};

function replyRefusal(text: string): AuditedRefusal | undefined {
  if (text.length > 4096) return;
  try {
    const reply = JSON.parse(text) as {
      ok?: boolean;
      error?: unknown;
      value?: { ok?: boolean; error?: unknown };
    };
    const value = reply.ok === true ? reply.value : reply;
    if (value?.ok !== false) return;
    const error = value.error;
    const reason =
      typeof error === 'object' && error !== null && 'code' in error ? error.code : error;
    if (isAuditedRefusal(reason)) return reason;
  } catch {
    // The channel's normal response handling owns malformed replies.
  }
}
function subscription(frame: Frame): string | null {
  if (frame.kind === 'agent') return null;
  if (frame.kind !== 'workbench') return frame.kind;
  if ('call' in frame.body) return frame.body.call === 'lsp:visible' ? frame.body.call : null;
  const post = frame.body.post;
  if (!post || typeof post !== 'object' || !('type' in post)) return null;
  switch (post.type) {
    case 'visible':
    case 'watchFiles':
    case 'changes:subscribe':
      return post.type;
    default:
      return null;
  }
}
/** What joins this terminal's records on the two machines. */
function terminalIds({ name, connectionId }: Channel) {
  return {
    sessionId: channelName.terminal.safeParse(name).data,
    connectionId: uuid.safeParse(connectionId).data,
  };
}
export function acceptChannel(deps: Deps, from: DeviceCertificate, channel: AcceptedChannel) {
  if (channel.kind === 'terminal')
    channel.onClose((error) =>
      deps.log?.[error ? 'warn' : 'info'](
        'network',
        'A terminal channel from another machine closed',
        { ...terminalIds(channel), result: error ?? 'done' },
      ),
    );
  const blocked = deps.access.blocked(from.sub);
  if (blocked) return channel.close(blocked);
  if (!channelName[channel.kind].safeParse(channel.name).success) return channel.close('invalid');
  let handler: ChannelHandler | undefined;
  let ended = false;
  /** The one request that is still answered, after which the channel closes. Nothing else passes either way. */
  let last: string | undefined;
  let attached = false;
  let order = 0;
  const streams = new Map<string, { guards: Guard[]; order: number }>();
  const agents = channel.kind === 'rpc' && channel.name === 'agent';
  const workbench = channel.kind === 'rpc' && channel.name === 'workbench';
  const dropped = new Set<string>();
  /** Where typing was refused last. It comes a key at a time, and one word is enough. */
  let typedIn: unknown;
  /** A client takes a workbench closed with `no_access` for the loss of the whole machine. */
  const lost = () =>
    workbench && !deps.access.reaches({ via: 'client', person: from.person, device: from.sub });
  /** Requests whose work goes on. */
  const running = new Set<Request>();
  /** Those of an rpc channel that have no answer yet. */
  const unanswered = new Map<string, Request>();
  /** One record for each call, at its end. */
  function report(id: string, result: string, request?: Partial<Request>, error?: unknown) {
    if (channel.kind !== 'rpc' || !uuid.safeParse(id).success) return;
    deps.log?.[result === 'ok' ? 'debug' : 'warn']('network', 'A call from another machine ended', {
      callId: id,
      action: request?.action,
      result,
      durationMs: request?.since === undefined ? undefined : Date.now() - request.since,
      ...(error === undefined ? {} : { error }),
    });
  }
  function audit(request: Pick<Request, 'who' | 'action' | 'target'>, reason: unknown) {
    if (isAuditedRefusal(reason))
      deps.refusedAudit?.(request.who, request.action, reason, request.target);
  }
  function check({ who, action, resource, files }: Guard): NetworkErrorCode | null {
    const result = deps.access.decide(who, action, resource);
    if (!result.ok) return result.error;
    return files === 'owner' && result.files !== 'owner' ? 'no_access' : null;
  }
  function turnsOff({ frame }: Request) {
    if (frame.kind !== 'workbench' || !('call' in frame.body)) return false;
    if (frame.body.call !== 'machine.change') return false;
    const change = machineChange.safeParse(frame.body.args[0]);
    return change.success && change.data.set === 'remoteAccess' && !change.data.to;
  }
  function leave(id: string) {
    last = id;
    changed();
    streams.clear();
    handler?.dispose('remote_off');
    handler = undefined;
    const timer = setTimeout(() => channel.close('remote_off'), ANSWERING_MS);
    channel.onClose(() => clearTimeout(timer));
  }
  const changed = deps.access.onChanged(() => {
    if (ended || last !== undefined) return;
    const reason = deps.access.blocked(from.sub);
    const own = [...unanswered].find(([, request]) => turnsOff(request));
    if (reason === 'remote_off' && own) return leave(own[0]);
    if (reason) return channel.close(reason);
    if (lost()) return channel.close('no_access');
    if (!handler) return;
    for (const request of [...running, ...streams.values()]) {
      const error = request.guards.map(check).find((e) => e !== null);
      if (!error) continue;
      // The handler can't let go of a part, so the client has to connect again and ask for what is left.
      if (workbench || !agents || !('frame' in request)) {
        if ('frame' in request) audit(request, error);
        return channel.close(workbench ? 'stale' : error);
      }
      stop(request, error);
    }
    handler.restrict();
  });
  /** What had to be allowed when it closed. */
  let held: Guard[] = [];
  channel.mayStillSend(
    () => !deps.access.blocked(from.sub) && !lost() && held.every((guard) => check(guard) === null),
  );
  channel.onClose((error) => {
    if (ended) return;
    ended = true;
    held = [...running, ...streams.values()].flatMap(({ guards }) => guards);
    changed();
    streams.clear();
    running.clear();
    for (const [id, request] of unanswered) report(id, error ?? 'closed', request);
    unanswered.clear();
    handler?.dispose(error);
  });
  const refusal = (id: string, error: NetworkErrorCode) =>
    JSON.stringify({ id, ok: false, error, message: refusals[error] ?? error });
  /** One agent's call must not end the others', which share this channel. It is cancelled, and no longer answered. */
  function stop(request: Request, error: NetworkErrorCode, failure?: unknown) {
    request.guards = [];
    const { frame } = request;
    if (frame.kind !== 'agent') return;
    handler?.cancel?.(frame.body.id);
    if (!unanswered.delete(frame.body.id)) return;
    report(frame.body.id, error, request, failure);
    audit(request, error);
    // The channel is gone, and the caller with it.
    void channel.send(refusal(frame.body.id, error)).catch(() => {});
  }
  /**
   * The channel is also there for everything else. A person hears that what they asked for wasn't done, in the same
   * words whether or not it exists.
   */
  function drop(type: string, post: { type: unknown; sessionId?: unknown }) {
    if (!dropped.has(type)) deps.dropped(type);
    dropped.add(type);
    if (type === 'term:input') {
      if (typedIn === post.sessionId) return;
      typedIn = post.sessionId;
    }
    const why = refusalFor(post);
    if (why) return channel.send(JSON.stringify({ message: why }));
  }
  /** For a message that isn't, or can't be, a request. */
  function reject(body: string, error: NetworkErrorCode) {
    const alone = workbench && error === 'limit';
    const id = agents || alone ? idOf(body) : undefined;
    if (id !== undefined && unanswered.has(id)) return;
    if (id !== undefined) report(id, error);
    if (id !== undefined)
      return channel.send(agents ? refusal(id, error) : JSON.stringify({ id, ok: false, error }));
    if (alone && body.startsWith('{"post":{') && !lost()) {
      const post = knownPost(body);
      return drop(post.type, post);
    }
    return channel.close(error);
  }
  function send(text: string, first?: boolean) {
    if (channel.kind !== 'rpc') return channel.send(text);
    const id = idOf(text);
    if (last !== undefined && id !== last) return Promise.resolve();
    const request = id === undefined ? undefined : unanswered.get(id);
    const late = id === undefined ? agents : !unanswered.delete(id);
    if (late) return Promise.resolve();
    if (request && id !== undefined) {
      const failed = failedReply.exec(text.slice(0, 128));
      report(id, failed ? (failed[1] ?? 'failed') : 'ok', request);
    }
    if (request && deps.refusedAudit) audit(request, replyRefusal(text));
    const sent = first ? channel.send(text, true) : channel.send(text);
    // It settles once the other side has the answer. Closing before that would throw it away.
    if (last !== undefined) void sent.catch(() => {}).then(() => channel.close('remote_off'));
    return sent;
  }
  function answer({ kind, body }: Frame, error: NetworkErrorCode, request?: Partial<Request>) {
    if ('id' in body) report(String(body.id), error, request);
    if (kind === 'terminal' && body.t === 'submit' && attached) {
      return channel.send(
        JSON.stringify({
          t: 'submitted',
          requestId: body.requestId,
          status: 'unavailable',
        }),
      );
    }
    if (kind === 'terminal' && attached && error === 'no_access')
      return channel.send(JSON.stringify({ t: 'refused', error }));
    if (kind === 'workbench' && 'id' in body)
      return channel.send(JSON.stringify({ id: body.id, ok: false, error }));
    if (kind === 'agent') return channel.send(refusal(body.id, error));
    // The same as for a file that isn't there: the difference would tell that it is.
    if (kind === 'preview' && handler && error === 'no_access')
      return channel.send(JSON.stringify({ id: body.id, error: 'not_found' }));
    if (kind === 'workbench' && (error === 'no_access' || error === 'limit') && !lost()) {
      const refused = error === 'no_access' ? refusedStart(body) : null;
      if (refused) return channel.send(refused);
      const post = postType.parse(body);
      return drop(post.type, post);
    }
    return channel.close(error);
  }
  /** Runs one request with its guards in place. Settles when the next message may be taken. */
  async function run(
    target: ChannelHandler,
    frame: Frame,
    who: Principal,
    files: Files,
    guards: Guard[],
    action: RemoteAction,
    primary?: Resource,
  ) {
    const key = subscription(frame);
    const turn = ++order;
    const held: Promise<unknown>[] = [];
    const request: Request = {
      frame,
      guards,
      who,
      action,
      target: primary,
      since: Date.now(),
    };
    const id = channel.kind === 'rpc' && 'id' in frame.body ? frame.body.id : undefined;
    running.add(request);
    if (id !== undefined) unanswered.set(id, request);
    let handled!: Handled;
    let finished!: Promise<void>;
    const hold: Hold = (work) => {
      // It is awaited only after `handle` returns, and may fail before that.
      work.catch(() => {});
      if (ended) return;
      if (!running.has(request)) throw Error('Work must be held before the request ends');
      held.push(work);
    };
    hold.sessions = (of) => {
      for (const { session, action } of of) {
        const resource: Resource = { kind: 'session', machine: deps.machine, session };
        const result = deps.access.decide(who, action, resource);
        // Lost while the answer was made: the same end as losing it while the answer waits.
        if (!result.ok) return channel.close('stale');
        request.guards.push({ who, action, resource, files: result.files });
      }
    };
    function start() {
      handled = target.handle(frame, who, files, hold);
      finished = (async () => {
        try {
          const refusal = await handled;
          if (refusal) audit(request, refusal);
          let refused = false;
          while (held.length)
            if ((await Promise.all(held.splice(0))).includes(false)) refused = true;
          // A slow request must not put back what a later one replaced.
          if (!ended && key && !refused && (streams.get(key)?.order ?? 0) < turn)
            streams.set(key, { guards, order: turn });
        } catch (error) {
          if (!agents) {
            if (id !== undefined && unanswered.get(id) === request)
              report(id, 'failed', request, error);
            throw error;
          }
          stop(request, 'invalid', error);
        } finally {
          running.delete(request);
          if (id !== undefined && unanswered.get(id) === request) unanswered.delete(id);
        }
      })();
      // The person's own calls have reported it above.
      return finished.catch(() => {});
    }
    // Each call gets its own trace, which lasts as long as its work does.
    if (channel.kind === 'rpc') void withTrace(undefined, () => ensureTrace(start));
    else void start();
    if (channel.kind !== 'rpc') return finished;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        resolve();
        if (id !== undefined && unanswered.get(id) === request) {
          unanswered.delete(id);
          // The channel is gone, and the caller with it.
          void answer(frame, 'timeout', request)?.catch(() => {});
        }
      }, CALL_MS);
    });
    void finished.catch(() => channel.close('invalid')).finally(() => clearTimeout(timer));
    // How an agent's call failed is in its answer.
    return Promise.race([agents ? handled.catch(() => {}) : handled, late]);
  }
  channel.onMessage(async (body, tooLarge) => {
    if (ended || last !== undefined) return;
    try {
      const reason = deps.access.blocked(from.sub);
      if (reason) return channel.close(reason);
      if (tooLarge) return await reject(body, 'limit');
      const limit = budget(deps, from, channel, body);
      if (body.length > limit || Buffer.byteLength(body) > limit)
        return await reject(body, 'limit');
      const input = parseStrictJson(body, limit, STRUCTURE_MAX);
      if (body.length > LONG_CHARS) {
        await breathe();
        if (ended || last !== undefined) return;
      }
      const request = route(deps.machine, from, channel, input, deps.resolve);
      if (!request) return channel.close('no_access');
      const { frame, who, action, resources } = request;
      // Asked again while it runs: the answer to the first is the answer to both.
      if (channel.kind === 'rpc' && 'id' in frame.body && unanswered.has(frame.body.id)) return;
      if (!resources) {
        audit({ who, action }, 'no_access');
        return await answer(frame, 'no_access', { action });
      }
      if (frame.kind === 'terminal' && attached === (frame.body.t === 'attach'))
        return channel.close('invalid');
      let files: Files = resources.length ? 'owner' : 'filtered';
      const additions = new Map<string, Guard>();
      for (const resource of resources) {
        // A start requires Control and start on the machine, plus View of its space.
        const permission =
          action === 'session.start' && resource.kind === 'space' ? 'view' : action;
        const result = deps.access.decide(who, permission, resource);
        if (!result.ok) {
          audit({ who, action, target: resource }, result.error);
          return await answer(frame, result.error, { action });
        }
        if (result.files === 'filtered') files = 'filtered';
        // An open terminal retains View, never an old permission to type.
        const required = frame.kind === 'terminal' ? 'view' : permission;
        const key = JSON.stringify([who, required, resource]);
        additions.set(key, { who, action: required, resource, files: result.files });
        if (additions.size > GUARDS_MAX) return await answer(frame, 'limit', { action });
      }
      const key = subscription(frame);
      const guards = [...additions.values()];
      let count = guards.length;
      for (const [name, stream] of streams) if (name !== key) count += stream.guards.length;
      // Work past its time limit still counts, also when it guards nothing.
      for (const request of running) count += request.guards.length || 1;
      if (count > GUARDS_MAX) return await reject(body, 'limit');
      const { name, kind } = channel;
      handler ??= deps.open(
        {
          name,
          kind,
          send,
          close: (reason) => channel.close(reason),
        },
        who,
        files,
      );
      if (frame.kind === 'terminal' && !attached) {
        attached = true;
        deps.log?.info(
          'network',
          'A terminal channel from another machine attached',
          terminalIds(channel),
        );
      }
      if (frame.kind === 'workbench' && 'post' in frame.body && action === 'type') typedIn = null;
      await run(
        handler,
        frame,
        who,
        files,
        guards,
        action,
        resources.length === 1 ? resources[0] : undefined,
      );
    } catch (error) {
      if (ended) return;
      if (error instanceof UnreadableCall) {
        const { id } = error;
        // Its answer would be taken for that of the call that is running under this id.
        if (unanswered.has(id)) return;
        report(id, 'invalid');
        return await channel.send(JSON.stringify({ id, ok: false, error: 'invalid' }));
      }
      await reject(body, error instanceof JsonComplexityLimit ? 'limit' : 'invalid');
    }
  });
}
