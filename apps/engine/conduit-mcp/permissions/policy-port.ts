import type {
  LocalPolicyEdit,
  LocalPolicyReviewResult,
  PolicyBatchReview,
  PolicyBatchSaveResult,
  PolicyConsequence,
  PolicyEditResult,
  PolicyUiState,
} from '@conduit/workspace/conduit-mcp/policy-types';
import type { CliKind } from '@conduit/workspace/conduit-mcp/tool-policy';
import type { RemotePolicyEdit } from '@conduit/workspace/conduit-mcp/ui-types';
import type { PolicyService } from './policy-service';

interface AgentSession {
  sessionId: string;
  launchedCli: CliKind | null;
}

export interface PolicyPort {
  view(): { rev: string; policy: PolicyUiState };
  /** Also of a session's own rules, which are saved elsewhere. */
  review(edit: LocalPolicyEdit): Extract<LocalPolicyReviewResult, { ok: false }> | PolicyEditReview;
  save(edit: RemotePolicyEdit, nativeReview?: string): PolicyEditResult;
  reviewBatch(edits: readonly LocalPolicyEdit[]): PolicyBatchReview;
  saveBatch(
    edits: readonly LocalPolicyEdit[],
    token: string,
    digest: string,
    confirmed: readonly PolicyConsequence[],
  ): PolicyBatchSaveResult;
  retry(): PolicyEditResult;
  revoke(grantId: string): PolicyEditResult;
}
interface PolicyEditReview {
  ok: true;
  losesAccess: boolean;
  /** Set when the edit changes how agent programs start; `save` wants it back. */
  nativeReview?: string;
}

/** This machine's policy for its owner's other devices: see config-service.ts, which checks `rev`. */
export function createPolicyPort(d: {
  service: Pick<
    PolicyService,
    | 'ui'
    | 'rev'
    | 'losesAccess'
    | 'reviewLocalPolicy'
    | 'reviewBatch'
    | 'saveBatch'
    | 'saveAssignment'
    | 'saveProfile'
    | 'deleteProfile'
    | 'retrySave'
    | 'revokeGrant'
  >;
  validateBatchEntry(edit: LocalPolicyEdit): boolean;
  sessions(): AgentSession[];
  /** The agents at work now: an edit can take something from them. */
  running(): AgentSession[];
  /** Waiting questions follow the rules, so they are looked at again after each change. */
  recheck(): void;
}): PolicyPort {
  const { service } = d;
  const token = () => service.ui([]).editToken;
  const followed = (result: PolicyEditResult): PolicyEditResult => {
    if (result.ok || result.applied) d.recheck();
    return result;
  };
  return {
    view: () => ({ rev: service.rev(), policy: service.ui(d.sessions()) }),
    review(edit) {
      const review = service.reviewLocalPolicy(edit, token());
      if (!review.ok) return review;
      return {
        ok: true,
        losesAccess: service.losesAccess(edit, d.running()),
        ...(review.requiresNativeReview ? { nativeReview: review.digest } : {}),
      };
    },
    save(edit, review) {
      switch (edit.kind) {
        case 'assignment':
          return followed(service.saveAssignment(edit.point, edit.assignment, token(), review));
        case 'profile':
          return followed(service.saveProfile(edit.profile, token(), review));
        case 'delete-profile':
          return followed(service.deleteProfile(edit.profileId, edit.replacement, token(), review));
      }
    },
    reviewBatch: (edits) =>
      edits.every(d.validateBatchEntry)
        ? service.reviewBatch(edits, d.running())
        : { ok: false, error: 'invalid-value' },
    saveBatch(edits, token, digest, confirmed) {
      if (!edits.every(d.validateBatchEntry)) return { ok: false, error: 'invalid-value' };
      const result = service.saveBatch(edits, token, digest, confirmed, d.running());
      if (result.ok) d.recheck();
      return result;
    },
    retry: () => followed(service.retrySave()),
    revoke: (id) => followed(service.revokeGrant(id)),
  };
}
