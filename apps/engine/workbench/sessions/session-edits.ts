import type { AccessCheck, Principal } from '@conduit/protocol/network/access';
import type { ServerMethods, SessionMutation } from '@conduit/workspace/contracts/server-protocol';
import type { HostToWebview } from '@conduit/workspace/protocol';
import { z } from 'zod';
import { RpcFault } from '../../transport/pipe';
import { allowed } from '../config/config-part';
import { type ClientPart, parsed, typeOf } from '../part';

const setIcon = z.strictObject({
  type: z.literal('setSessionIcon'),
  id: z.string(),
  icon: z
    .string()
    .max(64)
    .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)
    .nullable(),
});
const rename = z.strictObject({
  type: z.literal('rename'),
  id: z.string(),
  name: z.string(),
  requestId: z.number().optional(),
});

const ids = z.array(z.string().max(128)).max(1024);
const move = z.strictObject({
  type: z.literal('session:setProject'),
  sessionId: z.string(),
  projectId: z.string().nullable(),
  space: z.string().optional(),
  confirmedGains: ids,
  confirmedRules: ids.optional(),
  requestId: z.number().optional(),
});

const folder = z.strictObject({
  type: z.enum(['session:addRoot', 'session:removeRoot', 'session:setHome']),
  sessionId: z.string(),
  path: z.string(),
  requestId: z.number().optional(),
});

const locate = z.strictObject({
  type: z.literal('session:locateFolder'),
  sessionId: z.string(),
  path: z.string(),
  to: z.string(),
  requestId: z.number(),
});

type OpResult = Extract<HostToWebview, { type: 'session:opResult' }>;
type SessionCommand =
  | 'scheduler.setSessionAutoResume'
  | 'timers.offer'
  | 'sessions.addDirs'
  | 'sessions.dismissScope'
  | 'sessions.retryLaunch'
  | 'sessions.discardLaunch'
  | 'sessions.resolveConversationResume'
  | 'sessions.restart'
  | 'sessions.reparent'
  | 'sessions.cancelMove'
  | 'sessions.relaunch'
  | 'sessions.duplicate'
  | 'sessions.start';

const session = z.string().min(1).max(128);
const request = z.number().int();
const startOne = z.strictObject({
  type: z.enum(['duplicate', 'relaunch']),
  id: session,
});
const batch = z.strictObject({
  type: z.literal('session:relaunchBatch'),
  sessionIds: ids.min(1),
  requestId: request,
});
const reparent = z.strictObject({
  type: z.literal('session:reparent'),
  sessionIds: ids.min(1),
  parentId: session.nullable(),
  when: z.enum(['now', 'finished']).optional(),
  requestId: request,
});
const cancelMove = z.strictObject({
  type: z.literal('session:cancelMove'),
  sessionIds: ids.min(1),
  requestId: request,
});
const restart = z.strictObject({
  type: z.literal('session:restart'),
  sessionId: session,
  requestId: request,
  expectedGeneration: z.number().int().positive().nullable().optional(),
});

const addDirs = z.strictObject({
  type: z.literal('session:addDirsToAgent'),
  sessionId: session,
  requestId: request,
});

const launch = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('session:retryLaunch'), sessionId: session }),
  z.strictObject({ type: z.literal('session:discardLaunch'), sessionId: session }),
  z.strictObject({
    type: z.literal('session:resolveConversationResume'),
    sessionId: session,
    refusalId: z.string(),
    action: z.enum(['retry', 'start-new']),
  }),
]);
const dismiss = z.strictObject({
  type: z.literal('session:dismissAgentScope'),
  sessionId: session,
});

export interface SessionEditsDeps {
  run?<M extends SessionCommand>(
    method: M,
    params: ServerMethods[M]['params'],
    guard?: () => boolean,
    who?: Principal,
  ): Promise<ServerMethods[M]['result']>;
  editSession(
    session: string,
    mutation: SessionMutation,
  ): Promise<ServerMethods['sessions.mutate']['result']>;
  /** The project here of a Cloud space, or null when the owner has no such space. `allowed` is asked before one is made. */
  projectOfSpace(
    who: Principal | 'local',
    space: string,
    allowed: () => boolean,
  ): Promise<string | null>;
}

/** What a person changes about an agent itself. */
export function createSessionEdits(
  d: SessionEditsDeps & {
    who: Principal | 'local';
    access: Pick<AccessCheck, 'decide'> | null;
    machine(): string | null;
    emit(message: HostToWebview): void;
  },
): ClientPart {
  async function edit(session: string, mutation: SessionMutation, requestId?: number) {
    answer(await d.editSession(session, mutation), requestId);
  }
  function answer(
    { ok, reason, gains, rules, message, busy }: Omit<OpResult, 'type' | 'requestId'>,
    requestId?: number,
  ) {
    if (requestId !== undefined)
      d.emit({
        type: 'session:opResult',
        requestId,
        ok,
        ...(reason ? { reason } : {}),
        ...(gains ? { gains } : {}),
        ...(rules ? { rules } : {}),
        ...(message ? { message } : {}),
        ...(busy ? { busy } : {}),
      });
    else if (!ok) throw new RpcFault('invalid', 'The agent was not changed');
  }
  async function setSessionIcon(message: unknown) {
    const { id, icon } = parsed(setIcon, message);
    await edit(id, { op: 'setIconOverride', icon });
  }
  async function setName(message: unknown) {
    const { id, name, requestId } = parsed(rename, message);
    await edit(id, { op: 'rename', name }, requestId);
  }
  const isOwner = () => allowed(d);
  async function setProject(message: unknown) {
    const { sessionId, space, requestId, ...asked } = parsed(move, message);
    if (!isOwner()) throw new RpcFault('refused', 'access-ended');
    const projectId =
      space === undefined ? asked.projectId : await d.projectOfSpace(d.who, space, isOwner);
    if (!isOwner()) throw new RpcFault('refused', 'access-ended');
    if (space !== undefined && projectId === null) {
      answer({ ok: false, reason: 'unknown-project' }, requestId);
      return;
    }
    const { confirmedGains, confirmedRules } = asked;
    // The engine compares and moves in one turn. Nothing may wait between the two.
    await edit(
      sessionId,
      { op: 'setProject', projectId, confirmedGains, confirmedRules },
      requestId,
    );
  }
  async function setFolders(message: unknown) {
    const { type, sessionId, path, requestId } = parsed(folder, message);
    if (type === 'session:removeRoot')
      return edit(sessionId, { op: 'removeRoot', path }, requestId);
    // Either one opens a folder to everyone who reaches the agent.
    if (!isOwner()) throw new RpcFault('refused', 'access-ended');
    return edit(
      sessionId,
      { op: type === 'session:addRoot' ? 'addRoot' : 'setHome', path },
      requestId,
    );
  }
  async function locateFolder(message: unknown) {
    const { sessionId, path, to, requestId } = parsed(locate, message);
    if (!isOwner()) throw new RpcFault('refused', 'access-ended');
    const { ok, reason } = await d.editSession(sessionId, { op: 'locate', from: path, to });
    d.emit({
      type: 'session:locateResult',
      requestId,
      ok,
      path: to,
      ...(reason ? { reason } : {}),
    });
  }
  function run<M extends SessionCommand>(
    method: M,
    params: ServerMethods[M]['params'],
    ids?: string[],
    who?: Principal,
  ) {
    if (!d.run) throw new RpcFault('unavailable', 'The agent is unavailable');
    const guard = ids && (() => mayStart(ids));
    if (!guard && !who) return d.run(method, params);
    return who ? d.run(method, params, guard, who) : d.run(method, params, guard);
  }

  function mayStart(ids: string[]) {
    const { who, access } = d;
    if (who === 'local') return true;
    const machine = d.machine();
    return (
      !!machine &&
      who.via === 'client' &&
      access?.decide(who, 'session.start', { kind: 'machine', id: machine }).ok === true &&
      ids.every((id) => access.decide(who, 'view', { kind: 'session', machine, session: id }).ok)
    );
  }

  function requireStart(ids: string[]) {
    if (!mayStart(ids)) throw new RpcFault('refused', 'access-ended');
  }

  async function startSingle(message: unknown) {
    const { type, id } = parsed(startOne, message);
    requireStart([id]);
    if (type === 'duplicate') {
      const caller = d.who === 'local' ? undefined : d.who;
      const created = await run('sessions.duplicate', { sessionId: id }, [id], caller);
      const started = await run('sessions.start', { sessionId: created.sessionId }, [id], caller);
      if (!started.ok) throw new RpcFault('refused', 'The copy could not start');
    } else {
      const result = await run('sessions.relaunch', { sessionIds: [id], background: true }, [id]);
      if (!result.relaunched.length) throw new RpcFault('refused', 'The agent could not start');
    }
  }

  async function startBatch(message: unknown) {
    const { sessionIds, requestId } = parsed(batch, message);
    requireStart(sessionIds);
    const { relaunched } = await run(
      'sessions.relaunch',
      { sessionIds, background: true },
      sessionIds,
    );
    d.emit({ type: 'session:relaunchBatchResult', requestId, relaunched });
  }

  async function restartSession(message: unknown) {
    const { sessionId, requestId, expectedGeneration } = parsed(restart, message);
    requireStart([sessionId]);
    const result = await run('sessions.restart', { sessionId, expectedGeneration }, [sessionId]);
    if (result.ok && d.who !== 'local') {
      const started = await run('sessions.start', { sessionId }, [sessionId]);
      if (!started.ok) {
        d.emit({ type: 'agentScope:result', sessionId, requestId, ok: false });
        return;
      }
    }
    d.emit({ type: 'agentScope:result', requestId, ...result });
  }

  async function addDirsToAgent(message: unknown) {
    const { requestId, ...asked } = parsed(addDirs, message);
    d.emit({
      type: 'agentScope:result',
      requestId,
      ...(await run('sessions.addDirs', asked)),
    });
  }

  async function settleLaunch(message: unknown) {
    const { type, ...asked } = parsed(launch, message);
    const ids = [asked.sessionId];
    requireStart(ids);
    if (type === 'session:discardLaunch') return void (await run('sessions.discardLaunch', asked));
    const result =
      'refusalId' in asked
        ? await run('sessions.resolveConversationResume', asked, ids)
        : await run('sessions.retryLaunch', asked, ids);
    if (!result.ok) throw new RpcFault('refused', 'The agent could not start');
  }

  async function moveUnder(message: unknown) {
    const { sessionIds, parentId, when, requestId } = parsed(reparent, message);
    const asked = { sessionIds, parentId, ...(when && { when }) };
    const who = d.who === 'local' ? undefined : d.who;
    answer(await run('sessions.reparent', asked, undefined, who), requestId);
  }

  return {
    post(message) {
      const type = typeOf(message);
      if (type === 'duplicate' || type === 'relaunch') return startSingle(message);
      if (type === 'session:relaunchBatch') return startBatch(message);
      if (type === 'session:reparent') return moveUnder(message);
      if (type === 'session:cancelMove') {
        const { sessionIds, requestId } = parsed(cancelMove, message);
        return run('sessions.cancelMove', { sessionIds }).then((result) =>
          answer(result, requestId),
        );
      }
      if (type === 'session:dismissAgentScope') {
        const { sessionId } = parsed(dismiss, message);
        return run('sessions.dismissScope', { sessionId }).then(() => {});
      }
      if (
        type === 'session:retryLaunch' ||
        type === 'session:discardLaunch' ||
        type === 'session:resolveConversationResume'
      )
        return settleLaunch(message);
      if (type === 'session:addDirsToAgent') return addDirsToAgent(message);
      if (type === 'session:restart') return restartSession(message);
      if (type === 'session:setProject') return setProject(message);
      if (type === 'session:addRoot' || type === 'session:removeRoot' || type === 'session:setHome')
        return setFolders(message);
      if (type === 'session:locateFolder') return locateFolder(message);
      if (type === 'setSessionIcon') return setSessionIcon(message);
      return type === 'rename' ? setName(message) : null;
    },
    call: () => null,
    close() {},
  };
}
