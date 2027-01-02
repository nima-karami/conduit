import { BUILT_IN_PROFILES, pointKey } from '@conduit/workspace/conduit-mcp/policy-profiles';
import {
  type LocalPolicyEdit,
  POLICY_BATCH_MAX_EDITS,
  type PolicyUiState,
  type ProfileId,
} from '@conduit/workspace/conduit-mcp/policy-types';
import type { ConfigOp, ConfigReply } from '@conduit/workspace/contracts/machine-config';
import type { Session } from '@conduit/workspace/types';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { callsOn } from '../bridge';
import { Segmented } from '../components/segmented';
import { Waiting } from '../loading/loading';
import { type ConduitMcpApi, useConduitMcp } from '../messages/use-conduit-mcp';
import { type ActivityScope, PermissionsActivity } from '../permissions/permissions-activity';
import type { ActivityExceptionSource } from '../permissions/permissions-activity-why';
import type { PermissionController } from '../permissions/permissions-agents-list';
import {
  type AssignmentExceptionSeed,
  assignmentAt,
  inheritedAt,
  PermissionsAssignments,
} from '../permissions/permissions-assignments';
import { PermissionsGrants } from '../permissions/permissions-grants';
import { assignmentReviewItems, ReviewChanges } from '../permissions/review-changes';
import { RolesTable } from '../permissions/roles-table';
import type { OpenSessionActivity } from '../permissions/session-permissions-details';
import { StagedBar } from '../permissions/staged-bar';
import { stagedChanges } from '../permissions/staged-changes';
import { useDirty } from '../permissions/use-dirty';
import { useMarked } from '../shell/use-marked';
import { MCP_SECTION_STR, MCP_TAB_ORDER, type McpTabId } from './agent-setup-strings';
import { usePermissionMachines } from './use-permission-machines';
import '../permissions/settings-permissions.css';

export type BackHandler = () => boolean;

export interface McpSectionProps {
  tab: McpTabId;
  mcp?: ConduitMcpApi;
  machineName?: string;
  machineOld?: boolean;
  onOpenMachine?(): void;
  sessionEditToken?: string;
  config?(op: ConfigOp): Promise<ConfigReply>;
  /** Why there are no permissions to show; empty when the page already says it. */
  policyProblem?: string | null;
  onReloadPolicy?(): void;
  /** Staged changes are lost when Settings closes. */
  onDirtyChange?(dirty: boolean): void;
  /** The assignment editor's unstaged draft is also lost when its tab closes. */
  onAssignmentDraftChange?(dirty: boolean): void;
  activityAvailable?: boolean;
  /** Set with `machineName`, for another machine. */
  machineId?: string;
  controllers?: readonly PermissionController[];
  sessionRulesWritable?: boolean;
  sessionLabels?: Readonly<Record<string, string>>;
  spaceName?(id: string): string;
  onTabChange(tab: McpTabId): void;
  onRoleNameChange?(name: string | undefined): void;
  onOpenLibrary?(): void;
  serverConnected: boolean;
  sessions: Session[];
  exceptionSeed?: AssignmentExceptionSeed | null;
  onExceptionSeedConsumed?(): void;
  focusedAgentKey?: string;
  onFocusAgentSpent?(): void;
  onOpenSessionActivity?: OpenSessionActivity;
  onRelaunchPermissionSession?(sessionId: string, generation: number | null): Promise<void>;
  activityScope: ActivityScope;
  activityMachines?: readonly { id: string; name: string }[];
  onAddActivityException?(source: ActivityExceptionSource): void;
  registerBack(handler: BackHandler | null): void;
}

export function McpSection({
  tab,
  mcp: targetApi,
  machineId,
  machineName,
  machineOld,
  onOpenMachine,
  sessionEditToken,
  config,
  policyProblem,
  onReloadPolicy,
  onDirtyChange,
  onAssignmentDraftChange,
  activityAvailable = true,
  controllers,
  sessionLabels,
  sessionRulesWritable,
  spaceName,
  onTabChange,
  onRoleNameChange,
  onOpenLibrary,
  serverConnected,
  sessions,
  exceptionSeed,
  onExceptionSeedConsumed,
  focusedAgentKey,
  onFocusAgentSpent,
  onOpenSessionActivity,
  onRelaunchPermissionSession,
  activityScope,
  activityMachines,
  onAddActivityException,
  registerBack,
}: McpSectionProps) {
  const localApi = useConduitMcp();
  const mcp = targetApi ?? localApi;
  const tabs = activityAvailable ? MCP_TAB_ORDER : MCP_TAB_ORDER.filter((id) => id !== 'activity');
  const source = mcp.state?.policy;
  const machine = machineId ?? null;
  const [applied, setApplied] = useState<{
    machine: string | null;
    source: PolicyUiState;
    policy: PolicyUiState;
  } | null>(null);
  const acknowledged =
    applied && applied.machine === machine && applied.source === source ? applied.policy : null;
  const saved = acknowledged ?? source;
  const here = usePermissionMachines(machineName === undefined, saved?.editToken);
  const machines = controllers ?? here;
  const [failure, setFailure] = useState<string | null>(null);
  const retrying = useRef(false);
  const retrySave = async () => {
    if (retrying.current) return;
    retrying.current = true;
    setFailure(null);
    try {
      const result = await mcp.retryPolicy();
      if (!result) setFailure('The machine did not confirm the change.');
      else if (!result.ok) setFailure(`The change could not be saved (${result.error}).`);
    } catch {
      setFailure('The machine did not confirm the change.');
    } finally {
      retrying.current = false;
    }
  };
  const tabsId = useId();
  const [staged, setStaged] = useState(stagedChanges.empty);
  const [selectedRole, setSelectedRole] = useState<ProfileId | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [activityToolbar, setActivityToolbar] = useState<HTMLDivElement | null>(null);
  const [pending, setPending] = useState(false);
  const work = useRef(false);
  const section = useRef<HTMLDivElement>(null);
  const childBack = useRef<BackHandler | null>(null);
  const registerChildBack = useCallback((handler: BackHandler | null) => {
    childBack.current = handler;
  }, []);
  const entries = stagedChanges.entries(staged, machine);
  const review = stagedChanges.review(staged, machine);
  const policy = saved && stagedChanges.preview(staged, machine, saved);
  const role = tab === 'roles' ? policy?.profiles.find(({ id }) => id === selectedRole) : undefined;
  const roleName = role?.name;
  useLayoutEffect(() => {
    onRoleNameChange?.(roleName);
    return () => onRoleNameChange?.(undefined);
  }, [onRoleNameChange, roleName]);
  useMarked(section, '.settings-page', 'data-permission-role', Boolean(role));
  const editable = Boolean(
    saved && !saved.readOnly && serverConnected && sessionRulesWritable !== false,
  );
  const send = (op: ConfigOp) => (config ?? callsOn(machine).config)(op);
  useDirty(entries.length > 0, onDirtyChange);

  const closeReview = () => {
    if (work.current) return;
    setStaged(stagedChanges.closeReview(staged, machine));
    setMessage(null);
  };
  useEffect(() => {
    registerBack(() => {
      if (work.current) return true;
      if (review) {
        setStaged((current) => stagedChanges.closeReview(current, machine));
        setMessage(null);
        return true;
      }
      if (childBack.current?.()) return true;
      if (!role) return false;
      setSelectedRole(null);
      return true;
    });
    return () => registerBack(null);
  }, [machine, registerBack, review, role]);

  const stage = (edit: LocalPolicyEdit, startsFrom?: ProfileId) => {
    if (!saved || !editable || work.current) return false;
    const base = {
      ...saved,
      editToken: acknowledged?.editToken ?? sessionEditToken ?? saved.editToken,
    };
    const next = stagedChanges.stage(staged, machine, base, edit, startsFrom).state;
    if (stagedChanges.entries(next, machine).length > POLICY_BATCH_MAX_EDITS) {
      setMessage(`Review up to ${POLICY_BATCH_MAX_EDITS} changes at a time.`);
      return false;
    }
    setStaged(next);
    setMessage(null);
    return true;
  };
  const focusCurrent = () =>
    requestAnimationFrame(() => {
      if (document.activeElement !== document.body) return;
      section.current
        ?.querySelector<HTMLElement>(
          '.permission-role-heading h2, [role="tab"][aria-selected="true"]',
        )
        ?.focus();
    });
  const discard = () => {
    setStaged(stagedChanges.discard(staged, machine));
    setMessage(null);
    if (!saved?.profiles.some(({ id }) => id === selectedRole)) setSelectedRole(null);
    focusCurrent();
  };
  const read = async () => {
    const answer = await send({ op: 'policy.get' });
    return answer.ok && answer.result.op === 'policy' ? answer.result.policy : null;
  };

  const remember = (policy: PolicyUiState) => {
    if (source) setApplied({ machine, source, policy });
  };
  const rebase = (draft: typeof staged, base: Parameters<typeof stagedChanges.stale>[2]) => {
    const next = stagedChanges.stale(draft, machine, base);
    const count = stagedChanges.entries(next, machine).length;
    const removed = stagedChanges.entries(draft, machine).length - count;
    setStaged(next);
    const removedMessage =
      removed === 1 ? 'A staged change no longer applies.' : 'Some staged changes no longer apply.';
    setMessage(
      base.readOnly
        ? 'Permissions are read-only. Staged changes were kept.'
        : removed > 0
          ? count
            ? `${removedMessage} Review the remaining changes.`
            : removedMessage
          : 'Permissions changed. Review the changes again.',
    );
  };
  const refreshRejectedEdits = async (draft: typeof staged) => {
    const current = await read().catch(() => null);
    if (!current) return false;
    if (current.readOnly) {
      remember(current);
      rebase(draft, current);
      return true;
    }
    const next = stagedChanges.stale(draft, machine, current);
    if (
      stagedChanges.entries(next, machine).length ===
        stagedChanges.entries(draft, machine).length &&
      current.editToken === stagedChanges.token(draft, machine)
    )
      return false;
    remember(current);
    rebase(draft, current);
    onReloadPolicy?.();
    return true;
  };
  const requestReview = async () => {
    if (work.current || !editable) return;
    const request = stagedChanges.requestReview(staged, machine, crypto.randomUUID());
    if (!request) return;
    work.current = true;
    setPending(true);
    setMessage(null);
    setStaged(request.state);
    try {
      const answer = await send(request.op);
      if (!answer.ok || answer.result.op !== 'policyBatchReview') {
        if (
          !answer.ok &&
          (answer.error === 'not_found' || answer.error === 'invalid_value') &&
          (await refreshRejectedEdits(request.state))
        )
          return;
        setMessage(answer.ok ? 'Could not review permissions.' : answer.message);
        return;
      }
      const response = answer.result;
      if (response.editToken !== stagedChanges.token(request.state, machine)) {
        const current = await read().catch(() => null);
        if (current) remember(current);
        rebase(request.state, current ?? { ...response.before, editToken: response.editToken });
        onReloadPolicy?.();
        return;
      }
      setStaged(stagedChanges.acceptReview(request.state, machine, response));
    } catch {
      setMessage('Could not review permissions.');
    } finally {
      setPending(false);
      work.current = false;
    }
  };

  const apply = async (relaunch: boolean) => {
    if (work.current || !review || !editable) return;
    const op = stagedChanges.requestSave(staged, machine, crypto.randomUUID(), review.consequences);
    if (!op) return;
    work.current = true;
    setPending(true);
    setMessage(null);
    const native = review.nativeChanges.map(({ sessionId, generation }) => ({
      sessionId,
      generation:
        generation ??
        mcp.nativeGeneration?.(sessionId) ??
        sessions.find(({ id }) => id === sessionId)?.runtime?.generation ??
        null,
    }));
    let savedBatch = false;
    try {
      const answer: ConfigReply = await send(op).catch(() => ({
        ok: false,
        error: 'no_answer',
        message: 'The machine did not answer.',
      }));
      if (answer.ok && answer.result.op === 'policy') {
        remember(answer.result.policy);
        savedBatch = true;
        setStaged(stagedChanges.discard(staged, machine));
      } else if (
        !answer.ok &&
        (answer.error === 'stale' || answer.error === 'needs_confirmation')
      ) {
        const current = answer.current?.op === 'policy' ? answer.current.policy : await read();
        if (current) remember(current);
        if (current) rebase(staged, current);
        else {
          setStaged(stagedChanges.closeReview(staged, machine));
          setMessage('Permissions changed. Review the changes again.');
        }
      } else if (answer.ok || answer.error === 'no_answer' || answer.error === 'peer_unreachable') {
        const current = await read();
        const result = stagedChanges.lostAnswer(staged, machine, current);
        if (current) remember(current);
        savedBatch = result.outcome === 'saved';
        setStaged(result.state);
        if (result.outcome === 'not-saved')
          setMessage('Permissions were not saved. Try applying again.');
        if (result.outcome === 'unknown')
          setMessage('Could not tell if permissions were saved. Review again.');
      } else {
        if (
          (answer.error === 'not_found' || answer.error === 'invalid_value') &&
          (await refreshRejectedEdits(staged))
        )
          return;
        setMessage(answer.message);
      }
      onReloadPolicy?.();
      if (savedBatch) focusCurrent();
      if (savedBatch && relaunch && onRelaunchPermissionSession) {
        const attempted = await Promise.allSettled(
          native.map(({ sessionId, generation }) =>
            onRelaunchPermissionSession(sessionId, generation),
          ),
        );
        if (attempted.some(({ status }) => status === 'rejected'))
          setMessage('Permissions were saved. Some agents could not be relaunched.');
      }
    } catch {
      setStaged(stagedChanges.closeReview(staged, machine));
      setMessage('Could not refresh permissions. Review again.');
    } finally {
      setPending(false);
      work.current = false;
    }
  };

  if (machineOld) return null;
  if (saved && !saved.batchEdits)
    return (
      <div className="permission-outdated">
        <p>Update Conduit{machineName ? ` on ${machineName}` : ''} to manage permissions here.</p>
        {onOpenMachine && (
          <button className="btn btn--sm" type="button" onClick={onOpenMachine}>
            Open {machineName}
          </button>
        )}
      </div>
    );
  const sessionName = (id: string) =>
    sessionLabels?.[id] ?? sessions.find((session) => session.id === id)?.name ?? id;
  const profileName = (id: ProfileId) =>
    policy?.profiles.find((profile) => profile.id === id)?.name ??
    saved?.profiles.find((profile) => profile.id === id)?.name ??
    id;
  const titleOf = (edit: LocalPolicyEdit) => {
    if (edit.kind === 'profile') return profileName(edit.profile.id);
    if (edit.kind === 'delete-profile') return `Delete ${profileName(edit.profileId)}`;
    const point = edit.point;
    switch (point.kind) {
      case 'default':
        return 'New agents start with';
      case 'cli':
        return `${point.cli} default`;
      case 'session':
        return sessionName(point.sessionId);
      case 'peer':
        return (
          machines?.find(({ machineId }) => machineId === point.machineId)?.name ?? pointKey(point)
        );
    }
  };
  return (
    <div
      ref={section}
      className={
        role
          ? 'mcp-section permission-section permission-section--role'
          : 'mcp-section permission-section'
      }
      data-staged={entries.length > 0 || undefined}
    >
      {!role && (
        <div className="permission-section-toolbar">
          <Segmented
            variant="tabs"
            className="mcp-section__tabs"
            label={MCP_SECTION_STR.tablistLabel}
            value={tab}
            options={tabs.map((id) => ({
              id,
              label: MCP_SECTION_STR.tabs[id],
              tabId: `${tabsId}-${id}`,
              controls: `${tabsId}-section`,
            }))}
            onChange={onTabChange}
          />
          {tab === 'activity' && <div ref={setActivityToolbar} />}
        </div>
      )}
      <div
        className={
          tab === 'roles' || tab === 'agents'
            ? 'mcp-section__panel mcp-section__panel--split'
            : 'mcp-section__panel'
        }
        data-permission-tab={tab}
        role={role ? undefined : 'tabpanel'}
        id={`${tabsId}-section`}
        aria-labelledby={role ? undefined : `${tabsId}-${tab}`}
      >
        {policyProblem && (tab === 'roles' || tab === 'agents' || tab === 'grants') && (
          <div className="settings-conflict">
            <p role="alert">{policyProblem}</p>
            <button type="button" className="btn btn--sm" onClick={onReloadPolicy}>
              Try again
            </button>
          </div>
        )}
        {machineName && policy && (
          <>
            {policy.saveError && (
              <div className="settings-conflict">
                <p role="alert">{policy.saveError}</p>
                {!policy.readOnly && (
                  <button type="button" className="btn btn--sm" onClick={() => void retrySave()}>
                    Retry saving
                  </button>
                )}
              </div>
            )}
            {failure && <p role="alert">{failure}</p>}
            {policy.backupWarning && policy.backupWarning !== policy.saveError && (
              <p role="status">{policy.backupWarning}</p>
            )}
          </>
        )}
        {tab === 'roles' && saved && policy && (
          <RolesTable
            policy={policy}
            saved={saved}
            selectedId={selectedRole}
            select={setSelectedRole}
            stage={stage}
            drop={(edit) => setStaged(stagedChanges.drop(staged, machine, edit))}
            readOnly={!editable || pending}
            onViewAgents={() => {
              setSelectedRole(null);
              onTabChange('agents');
            }}
            onOpenLibrary={onOpenLibrary}
            libraryHere={machineId === undefined}
          />
        )}
        {!policy && !policyProblem && policyProblem !== '' && (
          <Waiting kind="settings" label="Loading permissions…" room={200} />
        )}
        {tab === 'agents' && policy && (
          <PermissionsAssignments
            policy={policy}
            machineName={machineName}
            controllers={machines}
            sessionLabels={sessionLabels}
            sessionRulesWritable={sessionRulesWritable}
            spaceName={spaceName}
            sessions={sessions}
            exceptionSeed={exceptionSeed}
            onExceptionSeedConsumed={onExceptionSeedConsumed}
            mcp={mcp}
            serverConnected={serverConnected && !pending}
            focusAgentKey={focusedAgentKey}
            onFocusAgentSpent={onFocusAgentSpent}
            onOpenActivity={onOpenSessionActivity}
            stageAssignment={(point, assignment) =>
              stage({ kind: 'assignment', point, assignment })
            }
            onDirtyChange={onAssignmentDraftChange}
            onRelaunch={onRelaunchPermissionSession}
            registerBack={registerChildBack}
          />
        )}
        {tab === 'grants' && policy && (
          <PermissionsGrants
            policy={{
              ...policy,
              editToken: source?.editToken ?? policy.editToken,
              readOnly: !editable,
            }}
            controllers={machines}
            spaceName={spaceName}
            sessionName={sessionName}
            grantLifecycle={mcp.grantLifecycle}
          />
        )}
        {tab === 'activity' && policy && (
          <PermissionsActivity
            toolbarHost={activityToolbar}
            key={JSON.stringify([
              activityScope.sessionId,
              activityScope.machineId,
              activityScope.item,
            ])}
            sessionId={activityScope.sessionId}
            machineId={activityScope.machineId}
            runsOn={machineId}
            item={activityScope.item}
            sessions={sessions.map((s) => ({ id: s.id, name: s.name }))}
            machines={
              activityMachines ?? machines?.map(({ machineId: id, name }) => ({ id, name }))
            }
            getActivity={mcp.getActivity}
            getActivityRow={machineName ? undefined : mcp.getActivityRow}
            allowOnce={mcp.allowOnce}
            onAddException={onAddActivityException}
            registerBack={registerChildBack}
          />
        )}
      </div>
      {!review && message && (
        <p className="permission-stage-message" role="alert">
          {message}
        </p>
      )}
      {entries.length > 0 && (
        <StagedBar
          count={entries.length}
          disabled={pending || !editable}
          discardDisabled={pending}
          onDiscard={discard}
          onReview={() => void requestReview()}
        />
      )}
      {review && (
        <ReviewChanges
          review={{ ...review, ok: true }}
          sessionName={sessionName}
          items={entries.flatMap(({ edit, before, after, changed, startsFrom }) => {
            const title = titleOf(edit);
            if (edit.kind === 'assignment') {
              const oldAssignment = assignmentAt(review.before, edit.point);
              const newAssignment = assignmentAt(review.after, edit.point);
              const point = edit.point;
              const controller =
                point.kind === 'peer' &&
                machines?.some(({ machineId }) => machineId === point.machineId);
              const previously = { ...review.before, sessions: saved?.sessions ?? {} };
              const next = { ...review.after, sessions: saved?.sessions ?? {} };
              return assignmentReviewItems({
                id: pointKey(edit.point),
                title,
                before: oldAssignment ?? inheritedAt(previously, edit.point, controller),
                after: newAssignment ?? inheritedAt(next, edit.point, controller),
                beforeName: (id) =>
                  review.before.profiles.find((role) => role.id === id)?.name ??
                  saved?.profiles.find((role) => role.id === id)?.name ??
                  id,
                afterName: profileName,
                changed,
                spaceName,
                inheritedBefore: !oldAssignment,
                inheritedAfter: !newAssignment,
              });
            }
            const name = after && 'name' in after ? after.name : '—';
            const startingRole = startsFrom
              ? [...review.after.profiles, ...review.before.profiles, ...BUILT_IN_PROFILES].find(
                  ({ id }) => id === startsFrom,
                )
              : undefined;
            return [
              {
                id: edit.kind === 'profile' ? edit.profile.id : edit.profileId,
                title: !before && edit.kind === 'profile' ? 'New role' : title,
                before: before && 'name' in before ? before.name : '—',
                after:
                  startsFrom && !before
                    ? startingRole
                      ? `${name}, from ${startingRole.name}`
                      : `${name}, starting role removed`
                    : edit.kind === 'delete-profile'
                      ? profileName(edit.replacement)
                      : name,
                startsFrom,
                changed,
              },
            ];
          })}
          relaunch={Boolean(onRelaunchPermissionSession && review.nativeChanges.length)}
          pending={pending}
          message={message}
          onBack={closeReview}
          onApply={(now) => void apply(now)}
        />
      )}
    </div>
  );
}
