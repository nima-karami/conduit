import { createHash } from 'node:crypto';
import type { PolicyEditError, PreviewDraft } from '@conduit/workspace/conduit-mcp/policy-types';
import type { McpUiState } from '@conduit/workspace/conduit-mcp/ui-types';
import type {
  PermissionError,
  PermissionOp,
  PermissionReply,
  PermissionResult,
} from '@conduit/workspace/contracts/machine-permissions';
import type { CodexPostureView } from '@conduit/workspace/contracts/native-launch';
import type { HostToWebview, WebviewToHost } from '@conduit/workspace/protocol';
import type { RequestService } from '../requests/request-service';
import type { createOwnerPermissions, Owner } from './owner-permissions';
import type { PolicyService } from './policy-service';

type News = Extract<HostToWebview, { type: 'permissions:changed' | 'mcp:activityRecorded' }>;
type Lifecycle = Extract<WebviewToHost, { type: 'mcp:grantLifecycle' }>['operation'];
export interface PermissionPort {
  run(device: string | null, op: PermissionOp): Promise<PermissionReply>;
  subscribe(listener: (event: News) => void): () => void;
}

function failure(
  error: PermissionError,
  message = 'Could not complete the permission request.',
): PermissionReply {
  return { ok: false, error, message };
}
function refused(error: PolicyEditError | 'unavailable'): PermissionReply {
  switch (error) {
    case 'conflict':
      return failure('stale', 'Permissions changed on this machine.');
    case 'invalid-value':
    case 'unknown-profile':
      return failure('invalid_value');
    case 'not-found':
    case 'no-copy':
      return failure('not_found');
    case 'too-large':
      return failure('too_large');
    case 'native-review-required':
      return failure('needs_confirmation');
    default:
      return failure('unavailable');
  }
}
const ok = (result: PermissionResult): PermissionReply => ({ ok: true, result });

export function createPermissionPort(d: {
  policy: PolicyService;
  requests: RequestService;
  owner: ReturnType<typeof createOwnerPermissions>;
  valid(draft: PreviewDraft): boolean;
  windowOf(id: string): number | null;
  native(): Pick<McpUiState, 'native'>;
  generation(id: string): number | null;
  thread(by: Owner, id: string, generation: number, link?: string): CodexPostureView;
  recheck(): void;
}) {
  const { policy, requests, owner } = d;
  const listeners = new Set<(event: News) => void>();
  const emit = (event: News) => {
    for (const listener of listeners) listener(event);
  };
  const revision = (value: unknown) =>
    createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const nativeView = ({ native }: ReturnType<typeof d.native>) => ({
    sessions: Object.fromEntries(
      Object.entries(native).map(([id, view]) => [id, { ...view, generation: d.generation(id) }]),
    ),
  });
  const requestRev = () => revision([requests.ownerPermissions(), policy.rev()]);
  let lastNative: string | undefined;
  let lastRequests: string | undefined;
  function changed(state: McpUiState) {
    if (!listeners.size) return;
    const native = revision(nativeView(state));
    const requests = requestRev();
    if (native === lastNative && requests === lastRequests) return;
    emit({
      type: 'permissions:changed',
      revs: {
        ...(lastNative !== native ? { native } : {}),
        ...(lastRequests !== requests ? { requests } : {}),
      },
    });
    lastNative = native;
    lastRequests = requests;
  }
  function lifecycle(by: string, op: Lifecycle) {
    const result =
      op.kind === 'undo'
        ? policy.undoGrantRevoke(op.token, by)
        : op.kind === 'extend'
          ? policy.extendGrant(op.id, op.revision, op.expectedToken)
          : op.kind === 'renew'
            ? policy.renewGrant(op.id, op.revision, op.expectedToken)
            : policy.revokeGrantWithUndo(op.id, op.revision, op.expectedToken, by);
    if (result.ok || result.applied) d.recheck();
    return result;
  }
  async function run(device: string | null, op: PermissionOp): Promise<PermissionReply> {
    const by: Owner =
      device === null ? { kind: 'desktop' } : { kind: 'owner-link', machineId: device };
    const rev = policy.rev();
    if ('baseRev' in op && op.baseRev !== rev) return refused('conflict');
    if ('draft' in op && op.draft && !d.valid(op.draft)) return refused('invalid-value');
    switch (op.op) {
      case 'check': {
        const result = owner.check(by, op.sessionId, op.intent, op.draft, policy.ui([]).editToken);
        return result.ok
          ? ok({ op: 'check', rev, decision: result.decision })
          : refused(result.error);
      }
      case 'replay': {
        const result = policy.replay(op.draft, policy.ui([]).editToken);
        if (!result.ok) return refused(result.error);
        const { sampled, changed, skipped, truncated, since } = result;
        return ok({ op: 'replay', rev, sampled, changed, skipped, truncated, since });
      }
      case 'grant.extend':
      case 'grant.renew':
      case 'grant.revokeWithUndo':
      case 'grant.undo': {
        const result = lifecycle(
          device === null ? 'desktop' : `device ${device}`,
          op.op === 'grant.undo'
            ? { kind: 'undo', token: op.token }
            : {
                kind:
                  op.op === 'grant.extend'
                    ? 'extend'
                    : op.op === 'grant.renew'
                      ? 'renew'
                      : 'revoke',
                id: op.id,
                revision: op.revision,
                expectedToken: policy.ui([]).editToken,
              },
        );
        return result.ok
          ? ok({ op: 'grant', rev: policy.rev(), undoToken: result.undoToken ?? null })
          : refused(result.error);
      }
      case 'activity.allowOnce': {
        const result = await owner.allowOnce(by, { id: op.id, at: op.at });
        return result.ok ? ok({ op: 'allowedOnce', rev: policy.rev() }) : refused(result.error);
      }
      case 'native.get': {
        const view = nativeView(d.native());
        return ok({ op: 'native', rev: revision(view), ...view });
      }
      case 'codexThread.get':
      case 'codexThread.link': {
        const { sessionId, generation } = op;
        return ok({
          op: 'codexThread',
          sessionId,
          generation,
          view: d.thread(
            by,
            sessionId,
            generation,
            op.op === 'codexThread.link' ? op.threadId : undefined,
          ),
        });
      }
      case 'requests.get':
        return ok({
          op: 'requests',
          rev: requestRev(),
          page: owner.page(by, op.state, op.cursor ?? undefined),
        });
      case 'requests.answer': {
        const session =
          device === null ? requests.ownerPermissions().find((r) => r.id === op.id)?.session : null;
        const result = await requests.answerPermission(
          op.id,
          op.answer,
          device === null
            ? { kind: 'you', windowId: session ? d.windowOf(session) : null }
            : { kind: 'remote', machineId: device },
        );
        if (result.ok) return ok({ op: 'answered', id: op.id, rev: requestRev() });
        return failure(
          result.reason === 'already_ended'
            ? 'ended'
            : result.reason === 'not_found'
              ? 'not_found'
              : result.reason === 'invalid_answer'
                ? 'invalid_value'
                : 'unavailable',
          result.message,
        );
      }
    }
  }
  const port: PermissionPort = {
    run,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return { port, emit, changed, lifecycle };
}
