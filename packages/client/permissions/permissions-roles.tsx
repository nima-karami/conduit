import { BUILT_IN_PROFILES } from '@conduit/workspace/conduit-mcp/policy-profiles';
import type {
  AssignmentPoint,
  PolicyEditResult,
  Profile,
  ProfileId,
  ProfileReviewDisplay,
  ToolRule,
} from '@conduit/workspace/conduit-mcp/policy-types';
import { TOOL_NAMES } from '@conduit/workspace/conduit-mcp/tool-policy';
import type { Session } from '@conduit/workspace/types';
import { useEffect, useId, useRef, useState } from 'react';
import type { BackHandler } from '../agent-setup/mcp-section';
import { SelectField } from '../components/select-field';
import { useLibraryState } from '../library/library-state';
import { Waiting } from '../loading/loading';
import type { ConduitMcpApi, PolicySaveResult } from '../messages/use-conduit-mcp';
import { machineLabel, type PermissionController } from './permissions-agents-list';
import { PermissionsProfileEditor } from './permissions-profile-editor';
import { PermissionsRoleDrawer } from './permissions-role-drawer';
import { PermissionsRoleList } from './permissions-role-list';
import { ROLES_STR } from './permissions-strings';
import { useDirty } from './use-dirty';

const STR = ROLES_STR;
const DEL = ROLES_STR.deletion;
const REVIEW = ROLES_STR.review;

/** `reviewed`: back from the review, so the draft already differs from what is saved. */
type Editing = { draft: Profile; before: Profile | null; token: string; reviewed?: true };
type Review = Editing & { candidate: Profile; digest?: string; display: ProfileReviewDisplay };
type Deletion = {
  profile: Profile;
  token: string;
  replacement: ProfileId | '';
  points: Array<{ point: AssignmentPoint; native: boolean }>;
  reviewed?: { replacement: Profile; digest?: string };
};

function mode(profile: Profile | null, cli: 'claude' | 'codex'): string {
  if (!profile) return 'No role';
  const value = profile.nativeModes?.[cli];
  return !value || value === 'unset' ? 'CLI default' : value;
}

function ruleText(rule: ToolRule): string {
  return [rule.decision, rule.when, rule.reach, rule.move]
    .filter((value) => value !== null)
    .join(' · ');
}

export function PermissionsRoles({
  serverConnected,
  mcp,
  sessions,
  registerBack,
  onViewAgents,
  onOpenLibrary,
  libraryHere,
  machineName,
  controllers,
  sessionLabels,
  onDirtyChange,
}: {
  serverConnected: boolean;
  mcp: ConduitMcpApi;
  sessions: Session[];
  registerBack(handler: BackHandler | null): void;
  onViewAgents(): void;
  onOpenLibrary?(): void;
  /** The Library read and saved here is this computer's, so another machine's page must not show it. */
  libraryHere: boolean;
  /** Another machine, which asks by itself before an edit takes something away. */
  machineName?: string;
  controllers?: readonly PermissionController[];
  sessionLabels?: Readonly<Record<string, string>>;
  onDirtyChange?(dirty: boolean): void;
}) {
  const replacementId = useId();
  const policy = mcp.state?.policy;
  const { config: libraryConfig } = useLibraryState();
  const [editing, setEditing] = useState<Editing | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);
  const [deletion, setDeletion] = useState<Deletion | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<ProfileId | null>(null);
  const editingRef = useRef(editing);
  editingRef.current = editing;
  const [edited, setEdited] = useState(false);
  useDirty(review !== null || editing?.reviewed === true || edited, onDirtyChange);
  const roles = policy ? [...BUILT_IN_PROFILES, ...policy.profiles.filter((p) => !p.builtIn)] : [];
  const selected = roles.find((p) => p.id === selectedId) ?? null;
  // Esc ladder, spec 2026-11-18-mcp-full-screen §2.
  useEffect(() => {
    registerBack(() => {
      if (pending) return true;
      if (deletion) {
        setDeletion(deletion.reviewed ? { ...deletion, reviewed: undefined } : null);
        setError(null);
        return true;
      }
      if (review) {
        setEditing({ ...review, draft: review.candidate, reviewed: true });
        setReview(null);
        setError(null);
        return true;
      }
      if (editing) {
        setEditing(null);
        return true;
      }
      if (selected) {
        setSelectedId(null);
        return true;
      }
      return false;
    });
    return () => registerBack(null);
  }, [registerBack, pending, deletion, review, editing, selected]);
  if (!policy) return <Waiting kind="settings" label="Loading permissions…" room={200} />;

  const currentPolicy = policy;
  const editToken = mcp.portableToken ?? currentPolicy.editToken;
  const readOnly = currentPolicy.readOnly || !serverConnected;
  function start(profile: Profile, copy: boolean) {
    const draft = structuredClone(profile);
    if (copy) {
      draft.id = `p-${crypto.randomUUID()}`;
      draft.name = `${profile.name} copy`;
      draft.builtIn = false;
    }
    setEditing({
      draft,
      before: copy ? null : structuredClone(profile),
      token: editToken,
    });
    setReview(null);
    setError(null);
  }
  function sessionName(id: string): string {
    const name = sessionLabels?.[id] ?? sessions.find((session) => session.id === id)?.name;
    return name ?? (machineName ? `An agent on ${machineName}` : id);
  }
  async function saveNow(candidate: Profile): Promise<PolicySaveResult | null> {
    if (!editing) return { ok: false, error: 'conflict' };
    const started = editing;
    const result = await mcp.saveProfile(structuredClone(candidate), started.token);
    if (result?.ok && editingRef.current === started) {
      setSelectedId(candidate.id);
      setEditing(null);
    }
    return result;
  }
  async function requestReview(candidate: Profile): Promise<PolicyEditResult | null> {
    if (!editing) return { ok: false, error: 'conflict' };
    const started = editing;
    const frozen = structuredClone(candidate);
    const result = await mcp.reviewLocalPolicy({ kind: 'profile', profile: frozen }, started.token);
    if (!result) return null;
    if (editingRef.current !== started) return { ok: true };
    if (!result.ok) return result;
    if (!result.profileDisplay) return { ok: false, error: 'invalid-value' };
    setReview({
      ...started,
      before: result.profileDisplay.before,
      candidate: result.profileDisplay.after,
      display: result.profileDisplay,
      ...(result.requiresNativeReview ? { digest: result.digest } : {}),
    });
    return { ok: true };
  }
  async function save() {
    if (!review) return;
    if (review.token !== editToken) {
      setError('Permissions changed while you were reviewing. Go back and reopen the role.');
      return;
    }
    setPending(true);
    setError(null);
    try {
      const result = await mcp.saveProfile(review.candidate, review.token, review.digest);
      if (result && !result.ok && result.error === 'canceled') return;
      if (!result?.ok) {
        setError(
          result?.error === 'no-answer'
            ? STR.maybeSaved
            : `Could not save role (${result?.error ?? 'timeout'}). Review the current permissions before retrying.`,
        );
      } else {
        setSelectedId(review.candidate.id);
        setReview(null);
        setEditing(null);
      }
    } catch {
      setError('Could not save role. Review the current permissions before retrying.');
    } finally {
      setPending(false);
    }
  }

  async function reviewDeletion() {
    if (
      !deletion ||
      !deletion.replacement ||
      inFlight.current ||
      readOnly ||
      deletion.token !== editToken
    )
      return;
    const replacement = [...BUILT_IN_PROFILES, ...currentPolicy.profiles].find(
      (p) => p.id === deletion.replacement,
    );
    if (!replacement) return;
    inFlight.current = true;
    setPending(true);
    setError(null);
    try {
      const result = await mcp.reviewLocalPolicy(
        { kind: 'delete-profile', profileId: deletion.profile.id, replacement: replacement.id },
        deletion.token,
      );
      if (!result?.ok)
        setError(
          `Could not review deletion (${result?.error ?? 'timeout'}). Reopen the role and try again.`,
        );
      else
        setDeletion({
          ...deletion,
          reviewed: {
            replacement: structuredClone(replacement),
            ...(result.requiresNativeReview ? { digest: result.digest } : {}),
          },
        });
    } catch {
      setError('Could not review deletion. Reopen the role and try again.');
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }
  async function confirmDeletion() {
    if (!deletion?.reviewed || inFlight.current || readOnly || deletion.token !== editToken) return;
    inFlight.current = true;
    setPending(true);
    setError(null);
    try {
      const result = await mcp.deleteProfile(
        deletion.profile.id,
        deletion.reviewed.replacement.id,
        deletion.token,
        deletion.reviewed.digest,
      );
      if (result && !result.ok && result.error === 'canceled') return;
      if (!result?.ok)
        setError(
          result?.error === 'no-answer'
            ? STR.maybeDeleted
            : `Could not delete role (${result?.error ?? 'timeout'}). Review current permissions before retrying.`,
        );
      else {
        setSelectedId(null);
        setDeletion(null);
      }
    } catch {
      setError('Could not delete role. Review current permissions before retrying.');
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }
  if (deletion) {
    const stale = deletion.token !== editToken;
    const options = [
      ...BUILT_IN_PROFILES,
      ...currentPolicy.profiles.filter((p) => !p.builtIn),
    ].filter((p) => p.id !== deletion.profile.id);
    const replacement = deletion.reviewed?.replacement;
    return (
      <section aria-label={DEL.sectionLabel}>
        <h2>{DEL.heading(deletion.profile.name)}</h2>
        {deletion.points.length ? (
          <>
            <p>
              These assignments will use the replacement role. Their exceptions and native mode
              setting stay in place.
            </p>
            <ul>
              {deletion.points.map(({ point, native }) => (
                <li key={JSON.stringify(point)}>
                  {point.kind === 'default'
                    ? 'Default'
                    : point.kind === 'cli'
                      ? `${point.cli} sessions`
                      : point.kind === 'session'
                        ? sessionName(point.sessionId)
                        : machineLabel(controllers, point.machineId)}
                  {native ? ' · native modes enabled' : ''}
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p>No assignments directly use this role.</p>
        )}
        {!replacement ? (
          <label htmlFor={replacementId}>
            {DEL.replacementLabel}{' '}
            <SelectField
              id={replacementId}
              ariaLabel={DEL.replacementLabel}
              value={deletion.replacement}
              options={[
                { value: '', label: DEL.choose },
                ...options.map((p) => ({ value: p.id, label: p.name })),
              ]}
              disabled={pending || readOnly || stale}
              onChange={(value) =>
                setDeletion({ ...deletion, replacement: value as ProfileId | '' })
              }
            />
          </label>
        ) : (
          <>
            <p>
              Replace {deletion.profile.name} with {replacement.name} in these assignments.
            </p>
            <h3>Before and after</h3>
            <table>
              <thead>
                <tr>
                  <th scope="col">Setting</th>
                  <th scope="col">Before</th>
                  <th scope="col">After</th>
                </tr>
              </thead>
              <tbody>
                {(['claude', 'codex'] as const).map((cli) => (
                  <tr key={cli}>
                    <th scope="row">{cli} at next launch, where enabled</th>
                    <td>{mode(deletion.profile, cli)}</td>
                    <td>{mode(replacement, cli)}</td>
                  </tr>
                ))}
                {TOOL_NAMES.filter(
                  (tool) =>
                    ruleText(deletion.profile.rules[tool]) !== ruleText(replacement.rules[tool]),
                ).map((tool) => (
                  <tr key={tool}>
                    <th scope="row">{tool}</th>
                    <td>{ruleText(deletion.profile.rules[tool])}</td>
                    <td>{ruleText(replacement.rules[tool])}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {deletion.reviewed?.digest && (
              <p>
                Confirming authorizes the reviewed native mode changes. They apply at the next
                launch where native modes are enabled.
              </p>
            )}
          </>
        )}
        {stale && <p role="alert">Permissions changed. Cancel and reopen this role.</p>}
        {error && <p role="alert">{error}</p>}
        <button
          type="button"
          className="btn"
          disabled={pending}
          onClick={() => {
            if (replacement) setDeletion({ ...deletion, reviewed: undefined });
            else setDeletion(null);
            setError(null);
          }}
        >
          {replacement ? DEL.back : DEL.cancel}
        </button>{' '}
        <button
          type="button"
          className="btn btn--primary"
          disabled={pending || readOnly || stale || !deletion.replacement}
          onClick={() => void (replacement ? confirmDeletion() : reviewDeletion())}
        >
          {pending ? DEL.working : replacement ? DEL.confirm : DEL.review}
        </button>
      </section>
    );
  }

  if (review)
    return (
      <section className="permissions-settings__review" aria-labelledby="permissions-review-title">
        <h2 id="permissions-review-title">{REVIEW.title}</h2>
        <p>Native modes apply at a future launch only when enabled for an assignment.</p>
        <table>
          <thead>
            <tr>
              <th scope="col">Agent mode at launch</th>
              <th scope="col">Before</th>
              <th scope="col">After</th>
            </tr>
          </thead>
          <tbody>
            {(['claude', 'codex'] as const).map((cli) => (
              <tr key={cli}>
                <th scope="row">{cli === 'claude' ? 'Claude' : 'Codex'}</th>
                <td>{mode(review.before, cli)}</td>
                <td>{mode(review.candidate, cli)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p>
          Role: {review.before?.name ?? 'New role'} → {review.candidate.name}
        </p>
        <h3>{review.before ? 'Changed tool rules' : 'Tool rules in the new role'}</h3>
        <table>
          <thead>
            <tr>
              <th scope="col">Tool</th>
              <th scope="col">Before</th>
              <th scope="col">After</th>
            </tr>
          </thead>
          <tbody>
            {TOOL_NAMES.filter(
              (tool) =>
                !review.before ||
                ruleText(review.before.rules[tool]) !== ruleText(review.candidate.rules[tool]),
            ).map((tool) => (
              <tr key={tool}>
                <th scope="row">{tool}</th>
                <td>{review.before ? ruleText(review.before.rules[tool]) : 'No role'}</td>
                <td>{ruleText(review.candidate.rules[tool])}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {review.digest && (
          <section aria-label="Native mode reach">
            <h3>Where native modes are enabled</h3>
            {review.display.optedInPoints.length === 0 ? (
              <p>No assignment currently enables this role's native modes.</p>
            ) : (
              <ul>
                {review.display.optedInPoints.map((point) => (
                  <li key={JSON.stringify(point)}>
                    {point.kind === 'default'
                      ? 'Default assignment'
                      : point.kind === 'cli'
                        ? `${point.cli} assignment`
                        : point.kind === 'session'
                          ? `Session ${sessionName(point.sessionId)}`
                          : machineLabel(controllers, point.machineId)}
                  </li>
                ))}
              </ul>
            )}
            <h3>Known sessions affected at their next launch</h3>
            {review.display.affectedSessions.length === 0 ? (
              <p>No currently known session has a changed next-launch mode.</p>
            ) : (
              <ul>
                {review.display.affectedSessions.map((row) => (
                  <li key={row.sessionId}>
                    {sessionName(row.sessionId)} · {row.family} ·{' '}
                    {row.point.kind === 'default'
                      ? 'default assignment'
                      : row.point.kind === 'cli'
                        ? `${row.point.cli} assignment`
                        : row.point.kind === 'session'
                          ? 'session assignment'
                          : 'machine assignment'}
                  </li>
                ))}
              </ul>
            )}
            {review.display.truncated && <p>Additional assignments or sessions are not shown.</p>}
            <p>Sessions and their launch choices can change after this review.</p>
          </section>
        )}
        {review.digest && (
          <p>Confirming authorizes these native mode changes for the reviewed role.</p>
        )}
        {review.token !== editToken && (
          <p role="alert">Permissions changed. Go back and reopen this role.</p>
        )}
        {error && <p role="alert">{error}</p>}
        <button
          className="btn"
          type="button"
          disabled={pending}
          onClick={() => {
            setEditing({ ...review, draft: review.candidate, reviewed: true });
            setReview(null);
            setError(null);
          }}
        >
          {REVIEW.back}
        </button>{' '}
        <button
          className="btn btn--primary"
          type="button"
          disabled={pending || readOnly || review.token !== editToken}
          onClick={() => void save()}
        >
          {pending ? REVIEW.saving : REVIEW.confirm}
        </button>
      </section>
    );
  const usage = new Map<ProfileId, number>();
  for (const { assignment } of currentPolicy.assignments)
    usage.set(assignment.profileId, (usage.get(assignment.profileId) ?? 0) + 1);
  const newAgentRole =
    currentPolicy.assignments.find((entry) => entry.point.kind === 'default')?.assignment
      .profileId ?? 'worker';
  const startDeletion = (profile: Profile) => {
    if (profile.builtIn || readOnly) return;
    const points = currentPolicy.assignments
      .filter(({ assignment }) => assignment.profileId === profile.id)
      .map(({ point, assignment }) => ({
        point: structuredClone(point),
        native: assignment.applyNative === true,
      }));
    setDeletion({
      profile: structuredClone(profile),
      token: editToken,
      replacement: points.length ? '' : 'worker',
      points,
    });
    setError(null);
  };
  return (
    <>
      <div
        className={editing ? 'permissions-roles permissions-roles--editing' : 'permissions-roles'}
      >
        <PermissionsRoleList
          profiles={roles}
          libraryHere={libraryHere}
          libraryConfig={libraryConfig ?? undefined}
          selectedId={(editing ? editing.draft.id : selected?.id) ?? null}
          usage={usage}
          newAgentRole={newAgentRole}
          readOnly={readOnly}
          compact={editing !== null || selected !== null}
          onSelect={(profile) => setSelectedId(profile.id)}
          onNew={() =>
            start(roles.find((p) => p.id === newAgentRole) ?? BUILT_IN_PROFILES[1], true)
          }
        />
        {editing ? (
          <div className="permissions-roles__side">
            <PermissionsProfileEditor
              key={`${editing.draft.id}-${editing.token}`}
              draft={editing.draft}
              readOnly={readOnly || editing.token !== editToken}
              onCancel={() => setEditing(null)}
              onSave={machineName ? saveNow : requestReview}
              oneStep={machineName !== undefined}
              onDirtyChange={setEdited}
              onDelete={
                editing.before && !editing.before.builtIn
                  ? () => {
                      const saved = roles.find((p) => p.id === editing.draft.id);
                      if (saved) startDeletion(saved);
                    }
                  : undefined
              }
              notice={
                editing.token !== editToken && (
                  <p role="alert">
                    Permissions changed. Cancel and reopen the role to edit the current version.
                  </p>
                )
              }
            />
          </div>
        ) : (
          selected && (
            <div className="permissions-roles__side">
              <PermissionsRoleDrawer
                key={selected.id}
                profile={selected}
                used={usage.get(selected.id) ?? 0}
                readOnly={readOnly}
                onClose={() => setSelectedId(null)}
                onDuplicate={(profile) => start(profile, true)}
                onEdit={(profile) => start(profile, false)}
                onDelete={startDeletion}
                onViewAgents={onViewAgents}
                libraryHere={libraryHere}
                onOpenLibrary={onOpenLibrary}
                libraryDisabled={!serverConnected}
              />
            </div>
          )
        )}
      </div>
    </>
  );
}
