import {
  attentionClass,
  attentionSessions,
  judgeItem,
  projectNeedsYou,
  quietHides,
  remoteQuieted,
  requestsShown,
} from '../attention';
import type { RequestView } from '../conduit-mcp/request-types';
import type { McpAttentionItem } from '../conduit-mcp/types';
import type { QuietState } from '../conduit-mcp/ui-types';
import { qualify, split } from '../contracts/machine-id';
import type { RuntimeHealth } from '../contracts/server-protocol';
import type { TrayCounts } from '../contracts/tray-protocol';
import { runningSessions } from '../quit-guard';
import type { SessionStateFields } from '../sessions/session-icon';
import type { AttentionReason } from '../types';

export interface TrayNeeds {
  openRequests: readonly (Pick<RequestView, 'session' | 'machine' | 'remote'> &
    Partial<Pick<RequestView, 'kind' | 'source'>> & { id?: string })[];
  waitingAsks: number;
  /** The agents here that wait on an approval, so one that is blocked too counts once. */
  awaitingApproval?: readonly string[] | undefined;
  attention?: readonly McpAttentionItem[] | undefined;
  accessCount?: number | undefined;
  libraryCount?: number | undefined;
  /** Questions of agents on other machines that wait here. */
  remoteAskCount?: number | undefined;
  /** Agents on other machines that need me, as the directory lists them. */
  remoteAgents?:
    | readonly { machine: string; session: string; questions?: number; quietable?: boolean }[]
    | undefined;
  /** Questions that wait on other machines, as the directory counts them. */
  machineQuestions?: number | undefined;
  quiet?: QuietState | undefined;
  /** Messages on other machines that need the owner, already judged by the window that knows them. */
  messagesThere?: readonly string[] | undefined;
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
  now = Date.now(),
): TrayCounts {
  const running = runningSessions(sessions);
  // A session with an open request or approval is already counted by it: an agent that asked and
  // went idle would otherwise read as two things needing you.
  const projected = running.map((session) => {
    if (!('attentionReason' in session)) return session;
    const state = session.attentionReason;
    const attention = !!state && attentionClass({ kind: 'agent', state }) === 'needs';
    return { ...session, busy: false, needsAttention: attention };
  });
  const { count: needsYou } = projectNeedsYou({
    requests: requestsShown(needs.openRequests, needs.quiet, now),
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
    approvals: (needs.awaitingApproval ?? []).map((sessionId) => ({ sessionId })),
    approvalCount: needs.waitingAsks + (needs.remoteAskCount ?? 0) + (needs.machineQuestions ?? 0),
    messages: [
      ...(needs.attention ?? []).filter((item) => judgeItem(item, needs.quiet, now) === 'needs'),
      ...(needs.messagesThere ?? []).map((id) => ({ id })),
    ],
    agents: [
      ...attentionSessions(projected)
        .filter(({ id }) => !quietHides({ attention: 'needs', sessionId: id }, needs.quiet, now))
        .map(({ id }) => ({ sessionId: id })),
      ...(needs.remoteAgents ?? [])
        .filter(({ machine, session, quietable }) => {
          const key = qualify(machine, session);
          return !remoteQuieted({ key, quietable }, 'needs', needs.quiet, now);
        })
        .map(({ machine, session, questions }) => ({
          sessionId: remoteSessionKey(machine, session),
          questions,
        })),
    ],
  });
  return { running: running.length, needsYou, health, stopping };
}
