import type {
  ServerMethods,
  SessionStartResult,
} from '@conduit/workspace/contracts/server-protocol';
import type { ProjectMoveRefusal } from '@conduit/workspace/protocol';

type Created = Extract<ServerMethods['sessions.create']['result'], { sessionId: string }>;
type Closed =
  | { ok: true }
  | { ok: false; code: 'unknown_session' | 'still_running'; message: string };

export interface AgentOpsPort {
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
