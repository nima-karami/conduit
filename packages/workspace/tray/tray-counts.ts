import { attentionSessions, projectNeedsYou } from '../attention';
import type { RequestView } from '../conduit-mcp/request-types';
import type { McpAttentionItem } from '../conduit-mcp/types';
import { split } from '../contracts/machine-id';
import type { RuntimeHealth } from '../contracts/server-protocol';
import type { TrayCounts } from '../contracts/tray-protocol';
import { runningSessions } from '../quit-guard';
import type { SessionStateFields } from '../sessions/session-icon';
import type { AttentionReason } from '../types';

export interface TrayNeeds {
  openRequests: readonly (Pick<RequestView, 'session' | 'machine' | 'remote'> & { id?: string })[];
  waitingAsks: number;
  attention?: readonly McpAttentionItem[] | undefined;
  accessCount?: number | undefined;
  libraryCount?: number | undefined;
  /** Questions of agents on other machines that wait here. */
  remoteAskCount?: number | undefined;
  /** Agents on other machines that need me, as the directory lists them. */
  remoteAgents?: readonly { machine: string; session: string; questions?: number }[] | undefined;
  /** Questions that wait on other machines, as the directory counts them. */
  machineQuestions?: number | undefined;
}

const remoteSessionKey = (machine: string, session: string) => JSON.stringify([machine, session]);

// See docs/specs/archive/2026-11-03-tray-helper.md §5 and §8 (L7).
export function trayCounts<
  T extends SessionStateFields & { id: string; attentionReason?: AttentionReason },
>(
  sessions: readonly T[],
  health: RuntimeHealth['state'],
  stopping: TrayCounts['stopping'],
  needs: TrayNeeds,
): TrayCounts {
  const running = runningSessions(sessions);
  // A session with an open request is already counted by it: an agent that asked and went idle
  // would otherwise read as two things needing you.
  const projected = running.map((session) =>
    'attentionReason' in session
      ? { ...session, busy: false, needsAttention: session.attentionReason != null }
      : session,
  );
  const { count: needsYou } = projectNeedsYou({
    requests: needs.openRequests,
    requestSession: (request) => {
      if (!request.remote) return request.session;
      if (request.session) {
        const { machine, id } = split(request.session);
        return remoteSessionKey(machine ?? request.machine, id);
      }
      return null;
    },
    accessCount: needs.accessCount ?? 0,
    libraryCount: needs.libraryCount ?? 0,
    approvals: [],
    approvalCount: needs.waitingAsks + (needs.remoteAskCount ?? 0) + (needs.machineQuestions ?? 0),
    messages: needs.attention ?? [],
    agents: [
      ...attentionSessions(projected).map(({ id }) => ({ sessionId: id })),
      ...(needs.remoteAgents ?? []).map(({ machine, session, questions }) => ({
        sessionId: remoteSessionKey(machine, session),
        questions,
      })),
    ],
  });
  return { running: running.length, needsYou, health, stopping };
}
