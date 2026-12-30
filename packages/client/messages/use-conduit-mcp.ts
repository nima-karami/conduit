import type { ActivityLookup } from '@conduit/workspace/conduit-mcp/activity-log';
import type { ActivityPage, ActivityQuery } from '@conduit/workspace/conduit-mcp/activity-query';
import type {
  Assignment,
  AssignmentPoint,
  GrantLifecycleResult,
  LocalPolicyEdit,
  LocalPolicyReviewResult,
  PermissionAnswer,
  PolicyEditResult,
  PreviewDraft,
  PreviewIntent,
  PreviewResult,
  Profile,
  ProfileId,
  ReplayResult,
} from '@conduit/workspace/conduit-mcp/policy-types';
import type {
  AnswerInput,
  AnswerRefusal,
  OwnerPermissionCursor,
  OwnerPermissionPage,
  PermissionAnswerResult,
  RequestAnswerResult,
  RequestsUiState,
} from '@conduit/workspace/conduit-mcp/request-types';
import type { ToolErrorCode } from '@conduit/workspace/conduit-mcp/types';
import type {
  McpAttachmentPayload,
  McpSendResult,
  McpThreadView,
  McpUiState,
} from '@conduit/workspace/conduit-mcp/ui-types';
import { MARK_MAX_IDS } from '@conduit/workspace/contracts/attention';
import type { CodexPostureView } from '@conduit/workspace/contracts/native-launch';
import type { WebviewToHost } from '@conduit/workspace/protocol';
import { useMemo, useSyncExternalStore } from 'react';
import { getOverlay, markedState, subscribeOverlay } from '../attention/marks-store';
import { post, subscribe } from '../bridge';
import { createMachineStore } from '../host/machine-store';
import { requestHost } from '../host-request';

const REQUEST_TIMEOUT_MS = 10_000;

const REFUSALS: readonly AnswerRefusal[] = [
  'not_found',
  'already_ended',
  'not_answerable',
  'invalid_answer',
  'peer_unreachable',
  'peer_incompatible',
  'peer_revoked',
];
const refusalOf = (reason: string | undefined): AnswerRefusal =>
  REFUSALS.find((r) => r === reason) ?? 'not_answerable';

/**
 * `canceled`: the person was asked about the consequences and chose not to save.
 * `no-answer`: another machine didn't answer, and reading it again didn't tell whether it saved.
 */
export type PolicySaveResult = PolicyEditResult | { ok: false; error: 'canceled' | 'no-answer' };

export interface ConduitMcpApi {
  /** The owner may inspect a machine before any of its terminals have opened here. */
  nativeGeneration?(sessionId: string): number | null | undefined;
  state: (McpUiState & { stale?: ReadonlySet<string> }) | null;
  /** Another machine's roles and assignments have their own revision; its sessions' rules another. */
  portableToken?: string;
  acknowledgeMigration(expectedToken: string): Promise<PolicyEditResult | null>;
  saveAssignment(
    point: AssignmentPoint,
    assignment: Assignment | null,
    expectedToken: string,
    nativeReview?: string,
  ): Promise<PolicySaveResult | null>;
  saveProfile(
    profile: Profile,
    expectedToken: string,
    nativeReview?: string,
  ): Promise<PolicySaveResult | null>;
  deleteProfile(
    profileId: ProfileId,
    replacement: ProfileId,
    expectedToken: string,
    nativeReview?: string,
  ): Promise<PolicySaveResult | null>;
  reviewLocalPolicy(
    edit: LocalPolicyEdit,
    expectedToken: string,
  ): Promise<LocalPolicyReviewResult | null>;
  retryPolicy(): Promise<PolicyEditResult | null>;
  getActivity(query: ActivityQuery): Promise<ActivityPage | null>;
  getActivityRow(id: string, at: string): Promise<ActivityLookup | null>;
  previewPolicy(
    sessionId: string,
    intent: PreviewIntent,
    draft: PreviewDraft | null,
    expectedToken: string,
  ): Promise<PreviewResult | null>;
  replayPolicy(draft: PreviewDraft, expectedToken: string): Promise<ReplayResult | null>;
  getOwnerPermissions(
    state: 'open' | 'closed',
    cursor?: OwnerPermissionCursor,
  ): Promise<OwnerPermissionPage | null>;
  linkCodexThread(
    sessionId: string,
    generation: number,
    threadId: string,
  ): Promise<CodexPostureView>;
  codexPostureQuery(sessionId: string, generation: number): Promise<CodexPostureView>;
  grantLifecycle(
    operation: Extract<WebviewToHost, { type: 'mcp:grantLifecycle' }>['operation'],
  ): Promise<GrantLifecycleResult | null>;
  revokeGrant(grantId: string): Promise<boolean>;
  allowOnce?(activityId: string, at: string): Promise<boolean>;
  getThread(threadId: string): Promise<McpThreadView | null>;
  send(
    req: Omit<Extract<WebviewToHost, { type: 'mcp:compose' }>, 'type' | 'requestId'>,
  ): Promise<McpSendResult | null>;
  getAttachment(
    messageId: string,
    attachmentId: string,
  ): Promise<McpAttachmentPayload | ToolErrorCode | null>;
  markRead(ids: string[]): void;
  allowMore(threadId: string): void;
  pause(sessionId: string, paused: boolean): void;
  retry(): void;
  answerRequest(requestId: string, answer: AnswerInput): Promise<RequestAnswerResult>;
  answerPermission(requestId: string, answer: PermissionAnswer): Promise<PermissionAnswerResult>;
}

// A module singleton, like timer-store.ts: the host answers `ready` once, possibly before any
// component has mounted, so the subscription can't wait for one.
type Snapshot = (McpUiState & { stale?: ReadonlySet<string> }) | null;
let snapshot: Snapshot = null;
/** As the machines say it, before what the person has marked. */
let said: Snapshot = null;
let away: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();
let quietMachines: string[] = [];
/** The other machines whose quiet state this window hears now. */
export const getQuietMachines = () => quietMachines;
export const getQuietSnapshot = () => snapshot?.quiet;
const states = createMachineStore<McpUiState>((values, stale, ids) => {
  const base = values[0];
  quietMachines = ids.flatMap((id) => (id && !stale.has(id) ? [id] : []));
  // Without a connection the directory decides, so what was heard before doesn't count.
  const heard = values.filter((_, at) => !stale.has(ids[at] ?? ''));
  away = stale;
  said = !base
    ? null
    : values.length === 1 && !stale.size
      ? base
      : {
          ...base,
          stale,
          enabled: values.some((v) => v.enabled),
          sessions: Object.assign({}, ...values.map((v) => v.sessions)),
          native: Object.assign({}, ...values.map((v) => v.native)),
          notConnected: Object.assign({}, ...values.map((v) => v.notConnected)),
          threads: values.flatMap((v) => v.threads),
          attention: values.flatMap((v) => v.attention),
          quiet: {
            sessions: Object.assign({}, ...heard.map((v) => v.quiet?.sessions)),
            threads: Object.assign({}, ...heard.map((v) => v.quiet?.threads)),
          },
          youUnread: values.reduce((n, v) => n + v.youUnread, 0),
          youUrgent: values.reduce((n, v) => n + v.youUrgent, 0),
          waitingAsks: values.reduce((n, v) => n + v.waitingAsks, 0),
          youUnreadByThread: values.flatMap((v) => v.youUnreadByThread),
          switchable: values.flatMap((v) => v.switchable),
          awaitingApproval: values.flatMap((v) => v.awaitingApproval),
          requests: {
            ...base.requests,
            open: values.flatMap((v) => v.requests.open),
            ended: values.flatMap((v) => v.requests.ended),
          },
        };
  show();
});
function show() {
  snapshot = said && markedState(said, getOverlay());
  for (const cb of listeners) cb();
}
subscribeOverlay(show);
subscribe((m, machine = null) => {
  if (m.type === 'mcp:state') states.set(machine, m.state);
});
/** Whether that machine (null for this one) has reported; each report changes `useConduitMcp`. */
export const hasMessagingState = (machine: string | null) => states.get(machine) !== undefined;
const subscribeState = (cb: () => void) => {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
};
const getState = () => snapshot;

export const getMcpSnapshot = () => snapshot;
export const getUnmarkedMcpSnapshot = () => said;
/** That machine's own state (null for this one), as it last said it. */
export const getMachineMcpState = (machine: string | null) => states.get(machine);
export const isMachineAway = (machine: string | null) => machine !== null && away.has(machine);

export async function getThread(threadId: string): Promise<McpThreadView | null> {
  const r = await requestHost(
    (requestId) => ({ type: 'mcp:thread:get', requestId, threadId }),
    ['mcp:thread'],
    REQUEST_TIMEOUT_MS,
  );
  return r?.thread ?? null;
}

export function markMessagesRead(ids: string[]) {
  // The engine refuses a longer list whole.
  for (let at = 0; at < ids.length; at += MARK_MAX_IDS)
    post({ type: 'mcp:markRead', messageIds: ids.slice(at, at + MARK_MAX_IDS) });
}

/** Read by request-open.ts outside React, where the hook is not available. */
export function getRequestsSnapshot(): RequestsUiState | null {
  return snapshot?.requests ?? null;
}

type LocalMcpApi = ConduitMcpApi & Required<Pick<ConduitMcpApi, 'allowOnce'>>;

const api: Omit<LocalMcpApi, 'state'> = {
  async acknowledgeMigration(expectedToken) {
    const r = await requestHost(
      (requestId) => ({ type: 'mcp:acknowledgeMigration', requestId, expectedToken }),
      ['mcp:policyEditResult'],
      REQUEST_TIMEOUT_MS,
    );
    return r?.result ?? null;
  },
  async saveAssignment(point, assignment, expectedToken, nativeReview) {
    const r = await requestHost(
      (requestId) => ({
        type: 'mcp:saveAssignment',
        requestId,
        point,
        assignment,
        expectedToken,
        ...(nativeReview === undefined ? {} : { nativeReview }),
      }),
      ['mcp:policyEditResult'],
      REQUEST_TIMEOUT_MS,
    );
    return r?.result ?? null;
  },
  async saveProfile(profile, expectedToken, nativeReview) {
    const r = await requestHost(
      (requestId) => ({
        type: 'mcp:saveProfile',
        requestId,
        profile,
        expectedToken,
        ...(nativeReview === undefined ? {} : { nativeReview }),
      }),
      ['mcp:policyEditResult'],
      REQUEST_TIMEOUT_MS,
    );
    return r?.result ?? null;
  },
  async deleteProfile(profileId, replacement, expectedToken, nativeReview) {
    const r = await requestHost(
      (requestId) => ({
        type: 'mcp:deleteProfile',
        requestId,
        profileId,
        replacement,
        expectedToken,
        ...(nativeReview === undefined ? {} : { nativeReview }),
      }),
      ['mcp:policyEditResult'],
      REQUEST_TIMEOUT_MS,
    );
    return r?.result ?? null;
  },
  async reviewLocalPolicy(edit, expectedToken) {
    const r = await requestHost(
      (requestId) => ({ type: 'mcp:reviewLocalPolicy', requestId, expectedToken, edit }),
      ['mcp:reviewLocalPolicyResult'],
      REQUEST_TIMEOUT_MS,
    );
    return r?.result ?? null;
  },
  async retryPolicy() {
    const r = await requestHost(
      (requestId) => ({ type: 'mcp:policyRetry', requestId }),
      ['mcp:policyEditResult'],
      REQUEST_TIMEOUT_MS,
    );
    return r?.result ?? null;
  },
  async linkCodexThread(sessionId, generation, threadId) {
    const r = await requestHost(
      (requestId) => ({ type: 'mcp:linkCodexThread', requestId, sessionId, generation, threadId }),
      ['mcp:codexPostureResult'],
      REQUEST_TIMEOUT_MS,
    );
    return r?.sessionId === sessionId && r.generation === generation
      ? r.view
      : { status: 'unavailable' };
  },
  async codexPostureQuery(sessionId, generation) {
    const r = await requestHost(
      (requestId) => ({ type: 'mcp:codexPostureQuery', requestId, sessionId, generation }),
      ['mcp:codexPostureResult'],
      REQUEST_TIMEOUT_MS,
    );
    return r?.sessionId === sessionId && r.generation === generation
      ? r.view
      : { status: 'unavailable' };
  },
  async getOwnerPermissions(state, cursor) {
    const r = await requestHost(
      (requestId) => ({
        type: 'mcp:ownerPermissions:get',
        requestId,
        state,
        ...(cursor ? { cursor } : {}),
      }),
      ['mcp:ownerPermissions'],
      REQUEST_TIMEOUT_MS,
    );
    return r?.page ?? null;
  },
  async grantLifecycle(operation) {
    const r = await requestHost(
      (requestId) => ({ type: 'mcp:grantLifecycle', requestId, operation }),
      ['mcp:grantLifecycleResult'],
      REQUEST_TIMEOUT_MS,
    );
    return r?.result ?? null;
  },
  async previewPolicy(sessionId, intent, draft, expectedToken) {
    const r = await requestHost(
      (requestId) => ({ type: 'mcp:preview', requestId, sessionId, intent, draft, expectedToken }),
      ['mcp:previewResult'],
      REQUEST_TIMEOUT_MS,
    );
    return r?.result ?? null;
  },
  async replayPolicy(draft, expectedToken) {
    const r = await requestHost(
      (requestId) => ({ type: 'mcp:replay', requestId, draft, expectedToken }),
      ['mcp:replayResult'],
      REQUEST_TIMEOUT_MS,
    );
    return r?.result ?? null;
  },
  async getActivityRow(id, at) {
    const response = await requestHost(
      (requestId) => ({ type: 'mcp:activity:lookup', requestId, id, at }),
      ['mcp:activity:row'],
      10_000,
    );
    return response?.result ?? null;
  },
  async getActivity(query) {
    const r = await requestHost(
      (requestId) => ({ type: 'mcp:activity:get', requestId, query }),
      ['mcp:activity'],
      REQUEST_TIMEOUT_MS,
    );
    return r?.page ?? null;
  },
  async revokeGrant(grantId) {
    const r = await requestHost(
      (requestId) => ({ type: 'mcp:revokeGrant', requestId, grantId }),
      ['mcp:policyResult'],
      REQUEST_TIMEOUT_MS,
    );
    return r?.ok === true;
  },
  async allowOnce(activityId, at) {
    const r = await requestHost(
      (requestId) => ({ type: 'mcp:allowOnce', requestId, activityId, at }),
      ['mcp:policyResult'],
      REQUEST_TIMEOUT_MS,
    );
    return r?.ok === true;
  },
  getThread,
  async send(req) {
    const r = await requestHost(
      (requestId) => ({ type: 'mcp:compose', requestId, ...req }),
      ['mcp:sent'],
      REQUEST_TIMEOUT_MS,
    );
    return r?.result ?? null;
  },
  async getAttachment(messageId, attachmentId) {
    const r = await requestHost(
      (requestId) => ({ type: 'mcp:attachment:get', requestId, messageId, attachmentId }),
      ['mcp:attachment'],
      REQUEST_TIMEOUT_MS,
    );
    if (!r) return null;
    return r.result.ok ? r.result.value : r.result.error;
  },
  markRead: markMessagesRead,
  allowMore(threadId) {
    post({ type: 'mcp:allowMore', threadId });
  },
  pause(sessionId, paused) {
    post({ type: 'mcp:pause', sessionId, paused });
  },
  retry() {
    post({ type: 'mcp:retry' });
  },
  answerRequest(requestId, answer) {
    // Not requestHost: it correlates by the numeric id it mints, and this reply carries the
    // request's own id.
    return new Promise((resolve) => {
      const settle = (result: RequestAnswerResult) => {
        clearTimeout(timer);
        unsubscribe();
        resolve(result);
      };
      const unsubscribe = subscribe((m) => {
        if (m.type === 'mcp:requestResult' && m.requestId === requestId) settle(m.result);
      });
      // Armed before post so a reply that lands synchronously still finds both handles set.
      const timer = setTimeout(
        () =>
          settle({
            ok: false,
            reason: 'not_found',
            message: 'Conduit did not answer; try again',
            request: null,
          }),
        REQUEST_TIMEOUT_MS,
      );
      post({ type: 'mcp:requestAnswer', requestId, answer });
    });
  },
  answerPermission(requestId, answer) {
    return new Promise((resolve) => {
      const settle = (result: PermissionAnswerResult) => {
        clearTimeout(timer);
        unsubscribe();
        resolve(result);
      };
      const unsubscribe = subscribe((m) => {
        if (m.type !== 'mcp:permissionResult' || m.requestId !== requestId) return;
        settle(
          m.ok
            ? { ok: true }
            : {
                ok: false,
                reason: refusalOf(m.reason),
                message: m.message ?? 'Conduit refused the answer',
              },
        );
      });
      const timer = setTimeout(
        () =>
          settle({
            ok: false,
            reason: 'not_answerable',
            message: 'Conduit did not answer; try again',
          }),
        REQUEST_TIMEOUT_MS,
      );
      post({ type: 'mcp:permissionAnswer', requestId, answer });
    });
  },
};

export function useConduitMcp(): LocalMcpApi {
  const state = useSyncExternalStore(subscribeState, getState, getState);
  return useMemo(() => ({ ...api, state }), [state]);
}
