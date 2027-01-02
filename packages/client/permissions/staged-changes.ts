import { BUILT_IN_PROFILES, pointKey } from '@conduit/workspace/conduit-mcp/policy-profiles';
import type {
  Assignment,
  LocalPolicyEdit,
  PolicyBatchProjection,
  Profile,
} from '@conduit/workspace/conduit-mcp/policy-types';
import type {
  ConfigOp,
  ConfigResult,
  Consequence,
} from '@conduit/workspace/contracts/machine-config';

type Machine = string | null;
type Value = Assignment | Profile | null;
type Review = Extract<ConfigResult, { op: 'policyBatchReview' }>;
type Snapshot = PolicyBatchProjection & {
  editToken: string;
  sessions?: Readonly<Record<string, unknown>>;
  readOnly?: boolean;
};
type Entry = {
  edit: LocalPolicyEdit;
  before: Value;
  after: Value;
  changed: boolean;
  startsFrom?: Profile['id'];
};
type Draft = {
  base: Snapshot;
  entries: ReadonlyMap<string, Entry>;
  requested: string | null;
  review: Review | null;
};
type Staged = ReadonlyMap<Machine, Draft>;

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === 'object')
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonical(Reflect.get(value, key))]),
    );
  return value;
}

const same = (a: unknown, b: unknown) =>
  JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

function keyOf(edit: LocalPolicyEdit) {
  if (edit.kind === 'assignment') return `point:${pointKey(edit.point)}`;
  return `role:${edit.kind === 'profile' ? edit.profile.id : edit.profileId}`;
}

function valueIn(policy: PolicyBatchProjection, edit: LocalPolicyEdit): Value {
  if (edit.kind === 'assignment') {
    const key = pointKey(edit.point);
    return policy.assignments.find(({ point }) => pointKey(point) === key)?.assignment ?? null;
  }
  const id = edit.kind === 'profile' ? edit.profile.id : edit.profileId;
  return policy.profiles.find((profile) => profile.id === id) ?? null;
}

const afterEdit = (edit: LocalPolicyEdit): Value =>
  edit.kind === 'assignment' ? edit.assignment : edit.kind === 'profile' ? edit.profile : null;

const editsOf = (draft: Draft) => [...draft.entries.values()].map(({ edit }) => edit);

function put(state: Staged, machine: Machine, draft: Draft | null): Staged {
  const next = new Map(state);
  if (draft?.entries.size) next.set(machine, draft);
  else next.delete(machine);
  return next;
}

function projection(policy: PolicyBatchProjection) {
  return {
    profiles: [...policy.profiles]
      .filter(({ builtIn }) => !builtIn)
      .sort((a, b) => a.id.localeCompare(b.id)),
    assignments: [...policy.assignments].sort((a, b) =>
      pointKey(a.point).localeCompare(pointKey(b.point)),
    ),
  };
}

export const stagedChanges = {
  empty: (): Staged => new Map(),
  entries(state: Staged, machine: Machine): readonly Entry[] {
    return [...(state.get(machine)?.entries.values() ?? [])];
  },
  stage(
    state: Staged,
    machine: Machine,
    base: Snapshot,
    edit: LocalPolicyEdit,
    startsFrom?: Profile['id'],
  ) {
    const draft = state.get(machine);
    const key = keyOf(edit);
    const entries = new Map(draft?.entries);
    const previous = draft?.base ?? base;
    const before = valueIn(previous, edit);
    const after = afterEdit(edit);
    if (same(before, after)) entries.delete(key);
    else
      entries.set(key, {
        ...draft?.entries.get(key),
        edit,
        before,
        after,
        changed: draft?.entries.get(key)?.changed ?? false,
        ...(startsFrom && { startsFrom }),
      });
    if (edit.kind === 'delete-profile') {
      for (const [otherKey, entry] of entries) {
        const other = entry.edit;
        if (other.kind === 'assignment' && other.assignment?.profileId === edit.profileId) {
          const assignment = { ...other.assignment, profileId: edit.replacement };
          if (same(entry.before, assignment)) entries.delete(otherKey);
          else
            entries.set(otherKey, { ...entry, edit: { ...other, assignment }, after: assignment });
        }
        if (other.kind === 'delete-profile' && other.replacement === edit.profileId)
          entries.set(otherKey, { ...entry, edit: { ...other, replacement: edit.replacement } });
      }
    }
    return {
      ok: true as const,
      state: put(state, machine, { base: previous, entries, requested: null, review: null }),
    };
  },
  review(state: Staged, machine: Machine) {
    return state.get(machine)?.review ?? null;
  },
  closeReview(state: Staged, machine: Machine): Staged {
    const draft = state.get(machine);
    return draft ? put(state, machine, { ...draft, requested: null, review: null }) : state;
  },
  token(state: Staged, machine: Machine) {
    return state.get(machine)?.base.editToken;
  },
  preview<T extends PolicyBatchProjection>(state: Staged, machine: Machine, saved: T): T {
    let profiles = saved.profiles;
    let assignments = saved.assignments;
    const removed = new Map<string, Profile['id']>();
    for (const { edit } of stagedChanges.entries(state, machine)) {
      if (edit.kind === 'profile') {
        profiles = profiles.some(({ id }) => id === edit.profile.id)
          ? profiles.map((profile) => (profile.id === edit.profile.id ? edit.profile : profile))
          : [...profiles, edit.profile];
      } else if (edit.kind === 'delete-profile') {
        removed.set(edit.profileId, edit.replacement);
        profiles = profiles.filter(({ id }) => id !== edit.profileId);
      } else {
        assignments = assignments.filter(({ point }) => pointKey(point) !== pointKey(edit.point));
        if (edit.assignment) assignments.push({ point: edit.point, assignment: edit.assignment });
      }
    }
    if (removed.size) {
      assignments = assignments.map((entry) => {
        const profileId = removed.get(entry.assignment.profileId);
        return profileId ? { ...entry, assignment: { ...entry.assignment, profileId } } : entry;
      });
    }
    return { ...saved, profiles, assignments };
  },
  drop(state: Staged, machine: Machine, edit: LocalPolicyEdit): Staged {
    const draft = state.get(machine);
    if (!draft?.entries.has(keyOf(edit))) return state;
    const entries = new Map(draft.entries);
    entries.delete(keyOf(edit));
    if (edit.kind === 'profile' && !valueIn(draft.base, edit)) {
      for (const [key, { edit: dependent }] of entries) {
        if (dependent.kind === 'assignment' && dependent.assignment?.profileId === edit.profile.id)
          entries.delete(key);
        if (dependent.kind === 'delete-profile' && dependent.replacement === edit.profile.id)
          entries.delete(key);
      }
    }
    return put(state, machine, { ...draft, entries, requested: null, review: null });
  },
  discard(state: Staged, machine: Machine): Staged {
    return put(state, machine, null);
  },
  stale(state: Staged, machine: Machine, base: Snapshot): Staged {
    const draft = state.get(machine);
    if (!draft || base.readOnly) return stagedChanges.closeReview(state, machine);
    const roles = new Set([...BUILT_IN_PROFILES, ...base.profiles].map(({ id }) => id));
    for (const { edit, before } of draft.entries.values()) {
      if (edit.kind === 'profile' && !before) roles.add(edit.profile.id);
    }
    const entries = new Map(
      [...draft.entries].flatMap(([key, entry]) => {
        const { edit } = entry;
        const before = valueIn(base, edit);
        const unavailable =
          edit.kind === 'assignment'
            ? (edit.point.kind === 'session' &&
                base.sessions &&
                !Object.hasOwn(base.sessions, edit.point.sessionId)) ||
              (edit.assignment && !roles.has(edit.assignment.profileId))
            : edit.kind === 'profile'
              ? entry.before && !before
              : !roles.has(edit.replacement);
        return unavailable || same(before, entry.after)
          ? []
          : [
              [
                key,
                { ...entry, before, changed: entry.changed || !same(entry.before, before) },
              ] as const,
            ];
      }),
    );
    return put(state, machine, { base, entries, requested: null, review: null });
  },
  requestReview(state: Staged, machine: Machine, requestId: string) {
    const draft = state.get(machine);
    if (!draft) return null;
    const edits = editsOf(draft);
    return {
      state: put(state, machine, { ...draft, requested: requestId, review: null }),
      op: { op: 'policy.batch.review', requestId, edits } satisfies ConfigOp,
    };
  },
  acceptReview(state: Staged, machine: Machine, review: Review): Staged {
    const draft = state.get(machine);
    if (!draft || draft.requested !== review.requestId || draft.base.editToken !== review.editToken)
      return state;
    return put(state, machine, { ...draft, requested: null, review });
  },
  requestSave(
    state: Staged,
    machine: Machine,
    requestId: string,
    confirmed: Consequence[],
  ): ConfigOp | null {
    const draft = state.get(machine);
    if (!draft) return null;
    const edits = editsOf(draft);
    if (!draft.review || draft.review.consequences.some((item) => !confirmed.includes(item)))
      return null;
    return {
      op: 'policy.batch.save',
      requestId,
      edits,
      editToken: draft.review.editToken,
      digest: draft.review.digest,
      confirmed,
    };
  },
  /** Call after the single policy read used to reconcile a lost batch answer. */
  lostAnswer(state: Staged, machine: Machine, read: Snapshot | null) {
    const draft = state.get(machine);
    if (!draft?.review) return { outcome: 'unknown' as const, state };
    if (!read || read.readOnly)
      return {
        outcome: 'unknown' as const,
        state: put(state, machine, { ...draft, requested: null, review: null }),
      };
    const current = projection(read);
    if (read.editToken !== draft.review.editToken && same(current, projection(draft.review.after)))
      return { outcome: 'saved' as const, state: put(state, machine, null) };
    if (read.editToken === draft.review.editToken && same(current, projection(draft.review.before)))
      return { outcome: 'not-saved' as const, state };
    return { outcome: 'unknown' as const, state: stagedChanges.stale(state, machine, read) };
  },
};
