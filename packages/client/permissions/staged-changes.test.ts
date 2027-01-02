import { OBSERVER } from '@conduit/workspace/conduit-mcp/policy-profiles';
import type {
  LocalPolicyEdit,
  Profile,
  ProfileId,
} from '@conduit/workspace/conduit-mcp/policy-types';
import type { ConfigResult } from '@conduit/workspace/contracts/machine-config';
import { describe, expect, it } from 'vitest';
import { stagedChanges as staging } from './staged-changes';

const role: Profile = {
  ...OBSERVER,
  id: 'p-custom',
  name: 'Custom',
  builtIn: false,
};
const add: LocalPolicyEdit = { kind: 'profile', profile: role };
const assign = (profileId: ProfileId) =>
  ({
    kind: 'assignment',
    point: { kind: 'session', sessionId: 's1' },
    assignment: { profileId, exceptions: [], onScreenOnly: false },
  }) satisfies LocalPolicyEdit;
const toCustom = assign(role.id);
const toWorker = assign('worker');
const defaults = {
  ...toWorker,
  point: { kind: 'default' },
} satisfies LocalPolicyEdit;
const snapshot = {
  profiles: [],
  assignments: [toWorker],
  editToken: 'token-1',
  rev: 'policy-1',
  batchEdits: true,
} as const;
const base = { ...snapshot, profiles: [], assignments: [...snapshot.assignments] };

function staged(edits: LocalPolicyEdit[]) {
  let state = staging.empty();
  for (const edit of edits) {
    const next = staging.stage(state, null, base, edit);
    expect(next.ok).toBe(true);
    state = next.state;
  }
  return state;
}

const comparison = { ok: false, error: 'unavailable' } as const;
const review = {
  op: 'policyBatchReview',
  requestId: 'review-1',
  editToken: base.editToken,
  digest: 'digest',
  consequences: ['agents_lose_access'],
  accessLosses: [],
  nativeChanges: [],
  before: base,
  after: { profiles: [role], assignments: [toCustom] },
  comparison,
} satisfies Extract<ConfigResult, { op: 'policyBatchReview' }>;

function requested(state = staged([add, toCustom])) {
  const result = staging.requestReview(state, null, review.requestId);
  if (!result) throw new Error('Missing batch review');
  return result;
}

describe('staged permission changes', () => {
  it('replaces the same target, drops restored values, and isolates machines', () => {
    const state = staged([add, toCustom, defaults]);
    const remote = staging.stage(state, 'remote', base, toCustom).state;
    const replaced = staging.stage(remote, null, base, toWorker).state;
    expect(staging.entries(replaced, null)).toEqual([
      { edit: add, before: null, after: role, changed: false },
      { edit: defaults, before: null, after: defaults.assignment, changed: false },
    ]);
    expect(staging.entries(replaced, 'remote')).toHaveLength(1);
    const dropped = staging.drop(replaced, null, add);
    expect(staging.entries(dropped, null)).toHaveLength(1);
    expect(staging.entries(staging.discard(dropped, null), 'remote')).toHaveLength(1);
  });

  it('reviews a new role and its assignment and saves the exact reviewed list', () => {
    const prepared = requested();
    expect(prepared.op).toEqual({
      op: 'policy.batch.review',
      requestId: 'review-1',
      edits: [add, toCustom],
    });
    const accepted = staging.acceptReview(prepared.state, null, review);
    expect(staging.requestSave(accepted, null, 'save-1', [])).toBeNull();
    expect(staging.requestSave(accepted, null, 'save-1', ['agents_lose_access'])).toEqual({
      op: 'policy.batch.save',
      requestId: 'save-1',
      edits: [add, toCustom],
      editToken: base.editToken,
      digest: review.digest,
      confirmed: ['agents_lose_access'],
    });
    const edited = staging.stage(prepared.state, null, base, defaults).state;
    expect(staging.acceptReview(edited, null, review)).toBe(edited);
    expect(staging.requestSave(edited, null, 'stale', ['agents_lose_access'])).toBeNull();
  });

  it('stages deletion of a role in use with its replacement', () => {
    const current = { ...base, profiles: [role], assignments: [toCustom] };
    const remove = { kind: 'delete-profile', profileId: role.id, replacement: 'worker' } as const;
    const state = staging.stage(staging.empty(), null, current, remove).state;
    expect(staging.entries(state, null)).toEqual([
      { edit: remove, before: role, after: null, changed: false },
    ]);
    expect(staging.requestReview(state, null, 'delete')).toMatchObject({
      op: { edits: [remove] },
    });
  });

  it('keeps edits on stale and flags only rules that changed underneath', () => {
    const accepted = staging.acceptReview(requested().state, null, review);
    const next = staging.stale(accepted, null, {
      ...base,
      editToken: 'new-token',
      assignments: [assign('lead')],
    });
    expect(staging.entries(next, null)).toMatchObject([
      { edit: add, changed: false },
      { edit: toCustom, before: { profileId: 'lead' }, changed: true },
    ]);
    expect(staging.requestSave(next, null, 'save', ['agents_lose_access'])).toBeNull();
    expect(staging.requestReview(next, null, 'review-2')).toMatchObject({
      op: { requestId: 'review-2', edits: [add, toCustom] },
    });
  });

  it('reconciles a lost save answer from one snapshot', () => {
    const accepted = staging.acceptReview(requested().state, null, review);
    const result = staging.lostAnswer(accepted, null, {
      ...base,
      ...review.after,
      editToken: 'new',
    });
    expect(result.outcome).toBe('saved');
    expect(staging.entries(result.state, null)).toHaveLength(0);
    expect(staging.lostAnswer(accepted, null, base)).toEqual({
      outcome: 'not-saved',
      state: accepted,
    });
    const unknown = staging.lostAnswer(accepted, null, {
      ...base,
      editToken: 'other',
      assignments: [assign('lead')],
    });
    expect(unknown.outcome).toBe('unknown');
    expect(staging.entries(unknown.state, null)).toHaveLength(2);
    expect(staging.requestSave(unknown.state, null, 'save', ['agents_lose_access'])).toBeNull();
    const unreadable = staging.lostAnswer(accepted, null, null);
    expect(unreadable.outcome).toBe('unknown');
    expect(staging.requestSave(unreadable.state, null, 'save', ['agents_lose_access'])).toBeNull();
  });

  it('projects new roles, staged assignments and replacements together', () => {
    const remove = { kind: 'delete-profile', profileId: role.id, replacement: 'worker' } as const;
    const current = { ...base, profiles: [role], assignments: [toCustom] };
    const state = staging.stage(staging.empty(), null, current, remove).state;
    expect(staging.preview(state, null, current)).toMatchObject({
      profiles: [],
      assignments: [toWorker],
    });
  });
  it('drops assignments that refer to a discarded new role', () => {
    const state = staged([add, toCustom, defaults]);
    const next = staging.drop(state, null, add);
    expect(staging.entries(next, null).map(({ edit }) => edit)).toEqual([defaults]);
  });

  it('carries the replacement into staged assignments for a role being deleted', () => {
    const current = { ...base, profiles: [role] };
    const first = staging.stage(staging.empty(), null, current, toCustom).state;
    const remove = { kind: 'delete-profile', profileId: role.id, replacement: 'lead' } as const;
    const next = staging.stage(first, null, current, remove).state;
    expect(staging.requestReview(next, null, 'review')).toMatchObject({
      op: { edits: [assign('lead'), remove] },
    });
  });
  it('drops edits that already match the refreshed policy', () => {
    const state = staged([add, toCustom]);
    const next = staging.stale(state, null, {
      profiles: [role],
      assignments: [toCustom],
      editToken: 'from-other-window',
    });
    expect(staging.entries(next, null)).toEqual([]);
    expect(staging.requestReview(next, null, 'again')).toBeNull();
  });
});

it('drops a session that ended and keeps unrelated changes reviewable', () => {
  const before = { ...base, sessions: { s1: {} } };
  let state = staging.stage(staging.empty(), null, before, assign('lead')).state;
  state = staging.stage(state, null, before, defaults).state;
  const current = { ...before, assignments: [], sessions: {}, editToken: 'after-close' };
  const next = staging.stale(state, null, current);
  expect(staging.requestReview(next, null, 'retry')?.op.edits).toEqual([defaults]);
});

it('drops a staged deletion if another window already removed the role', () => {
  const before = { ...base, profiles: [role] };
  const remove = { kind: 'delete-profile', profileId: role.id, replacement: 'worker' } as const;
  let state = staging.stage(staging.empty(), null, before, remove).state;
  state = staging.stage(state, null, before, defaults).state;
  const current = { ...before, profiles: [], editToken: 'after-delete' };
  const next = staging.stale(state, null, current);
  expect(staging.requestReview(next, null, 'retry')?.op.edits).toEqual([defaults]);
});

it('drops an assignment retargeted to its original Worker role', () => {
  const before = { ...base, profiles: [role] };
  const first = staging.stage(staging.empty(), null, before, toCustom).state;
  const remove = { kind: 'delete-profile', profileId: role.id, replacement: 'worker' } as const;
  const next = staging.stage(first, null, before, remove).state;
  expect(staging.requestReview(next, null, 'review')?.op.edits).toEqual([remove]);
});

it('keeps drafts when a read-only snapshot cannot establish what still exists', () => {
  const state = staged([add, toCustom, defaults]);
  const unavailable = {
    ...base,
    sessions: {},
    assignments: [],
    readOnly: true,
    editToken: 'unreadable',
  };
  const next = staging.stale(state, null, unavailable);
  expect(staging.entries(next, null).map(({ edit }) => edit)).toEqual([add, toCustom, defaults]);
});
