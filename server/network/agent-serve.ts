import type { AgentOp, AgentOpError, LinkFrame } from '../../src/contracts/link-protocol';
import type { ServerMethods, SessionStartResult } from '../../src/contracts/server-protocol';
import type { PlacementConfirm } from '../../src/placement';
import type { ProjectMoveRefusal } from '../../src/protocol';
import type { SpacePort } from '../../src/space-sync';
import type { Session } from '../../src/types';
import { RpcFault } from '../transport/pipe';
import type { AuditSink } from './audit-log';
import type { FolderListing } from './folder-list';

type Request = Extract<LinkFrame, { t: 'agent.req' }>;
type ReplyFrame = Extract<LinkFrame, { t: 'agent.res' }>;
type Mutation = ServerMethods['sessions.mutate']['result'];
type Created = Extract<ServerMethods['sessions.create']['result'], { sessionId: string }>;
type Closed =
  | { ok: true }
  | { ok: false; code: 'unknown_session' | 'still_running'; message: string };

export interface AgentOpsPort {
  get(id: string): Pick<Session, 'name' | 'status'> | undefined;
  rename(id: string, name: string): Promise<Mutation>;
  setProject(id: string, projectId: string | null, confirm: PlacementConfirm): Promise<Mutation>;
  relaunch(ids: string[]): Promise<{ relaunched: string[] }>;
  create(params: Record<string, unknown>): Promise<ServerMethods['sessions.create']['result']>;
  start(id: string): Promise<SessionStartResult>;
  close(id: string, onlyStopped?: true): Promise<Closed>;
}

export async function createAndStart(
  domain: Pick<AgentOpsPort, 'create' | 'start'>,
  params: Record<string, unknown>,
): Promise<
  { refusal: ProjectMoveRefusal } | { created: Created; started: SessionStartResult | null }
> {
  const created = await domain.create(params);
  if (created.refusal) return { refusal: created.refusal };
  const started = await domain.start(created.sessionId).catch(() => null);
  return { created, started };
}

const REFUSAL_AUDIT_MS = 60_000;
const CACHE_MS = 300_000;
const CACHE_MAX = 256;
const failure = (id: string, error: AgentOpError, message: string): ReplyFrame => ({
  t: 'agent.res',
  id,
  ok: false,
  error,
  message,
});

export function createAgentServe(deps: {
  controller(machineId: string): boolean;
  drive(machineId: string): boolean;
  peerName(machineId: string): string | undefined;
  domain: AgentOpsPort;
  spaces: Pick<SpacePort, 'localOf'>;
  folders(path: string | null): Promise<FolderListing | null>;
  resolveFolder(path: string): Promise<string | null>;
  send(machineId: string, frame: ReplyFrame): void;
  audit: AuditSink;
  now(): number;
}) {
  const lastRefusal = new Map<string, number>();
  const running = new Map<string, { op: AgentOp['op']; reply: Promise<ReplyFrame> }>();
  const completed = new Map<string, { op: AgentOp['op']; expires: number; frame: ReplyFrame }>();

  function placement(id: string, refusal: ProjectMoveRefusal): ReplyFrame {
    if (refusal.reason === 'links-unavailable')
      return failure(id, 'links_unavailable', refusal.message);
    return {
      t: 'agent.res',
      id,
      ok: false,
      error: 'needs_confirmation',
      message: 'Confirm the change in space access first.',
      confirm: {
        guests: refusal.gains.map((gain) => gain.name),
        guestIds: refusal.gains.map((gain) => gain.linkId),
        rules: refusal.rules,
      },
    };
  }

  function auditChange(peer: string, operation: string, name: string): void {
    deps.audit.record({
      kind: 'agent.manage',
      peer,
      peerName: deps.peerName(peer),
      target: name,
      detail: { operation },
    });
  }

  async function execute(peer: string, request: Request): Promise<ReplyFrame> {
    const { id, op } = request;
    if (op.op === 'folders') {
      const listing = await deps.folders(op.path);
      return listing
        ? { t: 'agent.res', id, ok: true, result: { op: 'folders', ...listing } }
        : failure(id, 'folder_missing', 'That folder is unavailable.');
    }
    if (op.op === 'start') {
      const projectId = op.space === null ? null : deps.spaces.localOf(op.space);
      if (op.space !== null && projectId == null)
        return failure(id, 'space_missing', 'That space has not reached this machine.');
      const home = await deps.resolveFolder(op.folder);
      if (home === null) return failure(id, 'folder_missing', 'That folder is unavailable.');
      const roots = await Promise.all(op.roots.map(deps.resolveFolder));
      const start = await createAndStart(deps.domain, {
        agentId: op.agentId,
        home,
        roots: roots.filter((root) => root !== null),
        ...(op.name === null ? {} : { name: op.name }),
        projectId,
        brief: op.brief,
        confirm: op.confirm,
        placement: { focus: false },
      });
      if ('refusal' in start) return placement(id, start.refusal);
      const {
        created: { sessionId, droppedRoots },
        started,
      } = start;
      const name = deps.domain.get(sessionId)?.name ?? op.name ?? op.agentId;
      if (started?.ok && !('viewed' in started)) {
        auditChange(peer, op.op, name);
        return {
          t: 'agent.res',
          id,
          ok: true,
          result: {
            op: 'start',
            sessionId,
            droppedRoots: [
              ...op.roots.filter((_root, index) => roots[index] === null),
              ...(droppedRoots ?? []).map(({ path }) => path),
            ],
          },
        };
      }
      if (started && !started.ok && started.refusal.reason === 'spawn_unconfirmed') {
        auditChange(peer, op.op, name);
        return failure(id, 'launch_unconfirmed', `${name} may have started. Check its row.`);
      }
      await deps.domain.close(sessionId);
      const cause = started && !started.ok ? started.refusal.reason : 'unknown cause';
      return failure(id, 'launch_failed', `The agent could not start (${cause}).`);
    }

    const session = deps.domain.get(op.sessionId);
    if (!session) return failure(id, 'not_found', 'The agent no longer exists.');
    switch (op.op) {
      case 'move': {
        const projectId = op.space === null ? null : deps.spaces.localOf(op.space);
        if (op.space !== null && projectId == null)
          return failure(id, 'space_missing', 'That space has not reached this machine.');
        const outcome = await deps.domain.setProject(op.sessionId, projectId ?? null, op.confirm);
        if (!outcome.ok) {
          if (outcome.reason === 'needs_confirmation')
            return placement(id, {
              reason: outcome.reason,
              gains: outcome.gains ?? [],
              rules: outcome.rules ?? [],
            });
          if (outcome.reason === 'links-unavailable')
            return failure(
              id,
              'links_unavailable',
              outcome.message ?? 'Space access is unavailable.',
            );
          return failure(
            id,
            outcome.reason === 'unknown-session' ? 'not_found' : 'invalid_value',
            outcome.message ?? 'The agent could not move.',
          );
        }
        break;
      }
      case 'rename': {
        const outcome = await deps.domain.rename(op.sessionId, op.name);
        if (!outcome.ok)
          return failure(
            id,
            outcome.reason === 'unknown-session' ? 'not_found' : 'invalid_value',
            outcome.message ?? 'The agent could not be renamed.',
          );
        break;
      }
      case 'relaunch': {
        const launched = await deps.domain.relaunch([op.sessionId]);
        if (!launched.relaunched.includes(op.sessionId))
          return failure(id, 'launch_failed', 'The agent could not relaunch.');
        break;
      }
      case 'remove': {
        const closed = await deps.domain.close(op.sessionId, true);
        if (!closed.ok)
          return failure(
            id,
            closed.code === 'still_running' ? closed.code : 'not_found',
            closed.message,
          );
        break;
      }
    }
    auditChange(peer, op.op, deps.domain.get(op.sessionId)?.name ?? session.name);
    return { t: 'agent.res', id, ok: true, result: { op: op.op } };
  }

  function executeFailure(request: Request, error: unknown): ReplyFrame {
    const { id, op } = request;
    if (error instanceof RpcFault) {
      if (op.op === 'start' && error.message === 'unknown-agent')
        return failure(id, 'unknown_agent', 'That agent is not installed on this machine.');
      if (op.op === 'start' && error.message === 'space-missing')
        return failure(id, 'space_missing', 'That space has not reached this machine.');
      if (op.op === 'start' && error.message === 'home-missing')
        return failure(id, 'folder_missing', 'That folder is unavailable.');
      if (error.kind === 'invalid' || error.kind === 'invalid_value')
        return failure(id, 'invalid_value', 'The agent request has an invalid value.');
    }
    return failure(id, 'unavailable', 'The agent operation is unavailable.');
  }

  return {
    forget(machineId: string): void {
      lastRefusal.delete(machineId);
    },
    async request(machineId: string, frame: Request, accepted = true): Promise<void> {
      const { id, op } = frame;
      const error =
        !accepted || !deps.controller(machineId)
          ? 'unavailable'
          : !deps.drive(machineId)
            ? 'capability_off'
            : null;
      if (error !== null) {
        const now = deps.now();
        if (now - (lastRefusal.get(machineId) ?? -Infinity) >= REFUSAL_AUDIT_MS) {
          lastRefusal.set(machineId, now);
          deps.audit.record({
            kind: 'agent.refused',
            peer: machineId,
            peerName: deps.peerName(machineId),
            detail: { operation: op.op, reason: error },
          });
        }
        deps.send(machineId, failure(id, error, 'Agent management is unavailable on this link.'));
        return;
      }

      const key = JSON.stringify([machineId, id]);
      const at = deps.now();
      for (const [cachedKey, cached] of completed)
        if (cached.expires <= at) completed.delete(cachedKey);
      const remembered = completed.get(key);
      const inProgress = running.get(key);
      if ((remembered ?? inProgress) && (remembered ?? inProgress)?.op !== op.op) {
        deps.send(
          machineId,
          failure(id, 'invalid_value', 'This attempt id belongs to another operation.'),
        );
        return;
      }
      if (remembered) {
        deps.send(machineId, remembered.frame);
        return;
      }
      if (inProgress) {
        deps.send(machineId, await inProgress.reply);
        return;
      }
      if (running.size >= CACHE_MAX) {
        deps.send(
          machineId,
          failure(id, 'unavailable', 'Too many agent operations are in progress.'),
        );
        return;
      }
      const reply = execute(machineId, frame).catch((error: unknown) =>
        executeFailure(frame, error),
      );
      running.set(key, { op: op.op, reply });
      const result = await reply;
      running.delete(key);
      if (op.op !== 'folders' && (result.ok || result.error === 'launch_unconfirmed')) {
        completed.set(key, { op: op.op, expires: deps.now() + CACHE_MS, frame: result });
        if (completed.size > CACHE_MAX) {
          const oldest = completed.keys().next();
          if (!oldest.done) completed.delete(oldest.value);
        }
      }
      deps.send(machineId, result);
    },
  };
}
