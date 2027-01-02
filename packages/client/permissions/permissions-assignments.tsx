import { defaultPeerAssignment } from '@conduit/workspace/conduit-mcp/policy-engine';
import { pointKey } from '@conduit/workspace/conduit-mcp/policy-profiles';
import type {
  Assignment,
  AssignmentPoint,
  PolicyUiState,
  PreviewDraft,
  Profile,
  ProfileId,
  ReplayResult,
  Scope,
} from '@conduit/workspace/conduit-mcp/policy-types';
import {
  CLI_KINDS,
  TOOL_GROUPS,
  TOOL_NAMES,
  type ToolName,
} from '@conduit/workspace/conduit-mcp/tool-policy';
import { folderKey } from '@conduit/workspace/folder-key';
import type { Session } from '@conduit/workspace/types';
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { BackHandler } from '../agent-setup/mcp-section';
import { SelectField } from '../components/select-field';
import { Toggle } from '../components/toggle';
import { IconChevron } from '../icons';
import { IconWorking } from '../loading/loading';
import { MCP_STR } from '../messages/conduit-mcp-strings';
import type { ConduitMcpApi } from '../messages/use-conduit-mcp';
import { pushToast } from '../overlays/toast-store';
import { ItemRow } from '../settings/rows';
import { ConflictLine } from '../source-control/conflict-line';
import { ruleWords, toolWords } from './permission-words';
import {
  type AgentRow,
  machineLabel,
  type PermissionController,
  PermissionsAgentsList,
} from './permissions-agents-list';
import { PermissionsAssignmentExceptions } from './permissions-assignment-exceptions';
import { PermissionsCheckRequest } from './permissions-check-request';
import { PermissionsDrawer } from './permissions-drawer';
import { groupCounts, groupState, groupText } from './permissions-role-summary';
import { ROLES_STR, TOOLS_STR } from './permissions-strings';
import {
  describeExceptionScope,
  SessionPermissionAddChange,
  SessionPermissionExceptions,
} from './session-permission-exceptions';
import {
  type OpenSessionActivity,
  SessionActiveGrants,
  SessionPermissionsDetails,
} from './session-permissions-details';
import { useDirty } from './use-dirty';

const STR = MCP_STR.sections.agents;

type Edit = {
  point: AssignmentPoint;
  draft: Assignment;
  before: Assignment;
  token: string;
  inline?: boolean;
};
type Review = Edit & {
  candidate: Assignment | null;
  after: Assignment;
  digest?: string;
  nativeRelaunch?: { sessionId: string; generation: number | null };
};
const fallback: Assignment = {
  profileId: 'worker',
  exceptions: [],
  onScreenOnly: false,
};

function label(point: AssignmentPoint, machines?: readonly PermissionController[]): string {
  switch (point.kind) {
    case 'default':
      return 'Default';
    case 'cli':
      return `${point.cli} sessions`;
    case 'session':
      return `Session ${point.sessionId}`;
    case 'peer':
      return machineLabel(machines, point.machineId);
  }
}
export function assignmentAt(
  policy: Pick<PolicyUiState, 'assignments'>,
  point: AssignmentPoint,
): Assignment | undefined {
  return policy.assignments.find((entry) => pointKey(entry.point) === pointKey(point))?.assignment;
}

export function inheritedAt(
  policy: Pick<PolicyUiState, 'assignments' | 'sessions'>,
  point: AssignmentPoint,
  controller = false,
): Assignment {
  if (point.kind === 'peer') return defaultPeerAssignment(controller);
  const cli = point.kind === 'session' ? policy.sessions[point.sessionId]?.launchedCli : null;
  const program = cli ? assignmentAt(policy, { kind: 'cli', cli }) : undefined;
  return (
    program ??
    (point.kind === 'default' ? fallback : (assignmentAt(policy, { kind: 'default' }) ?? fallback))
  );
}
function cliOf(policy: PolicyUiState, sessionId: string): string | null {
  const cli = policy.sessions[sessionId]?.launchedCli;
  return cli ? MCP_STR.cliName[cli] : null;
}
function profileFor(policy: PolicyUiState, assignment: Assignment): Profile | undefined {
  return policy.profiles.find((profile) => profile.id === assignment.profileId);
}
function exceptionEntries(assignment: Assignment) {
  const seen = new Map<string, number>();
  return assignment.exceptions.map((entry, index) => {
    const signature = JSON.stringify(entry);
    const count = seen.get(signature) ?? 0;
    seen.set(signature, count + 1);
    return { entry, index, key: `${signature}:${count}` };
  });
}
function Fact({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div>
      <dt>{term}</dt>
      <dd>{children}</dd>
    </div>
  );
}
function facts(policy: PolicyUiState, assignment: Assignment, spaceName?: (id: string) => string) {
  const profile = profileFor(policy, assignment);
  const atLaunch = (cli: 'claude' | 'codex') =>
    assignment.applyNative ? (profile?.nativeModes?.[cli] ?? 'CLI default') : 'CLI default';
  return (
    <>
      <dl className="permissions-facts">
        <Fact term="Role">{profile?.name ?? assignment.profileId}</Fact>
        <Fact term="On-screen only">{assignment.onScreenOnly ? 'Yes' : 'No'}</Fact>
        <Fact term="Native modes enabled">{assignment.applyNative ? 'Yes' : 'No'}</Fact>
        <Fact term="Claude at launch">{atLaunch('claude')}</Fact>
        <Fact term="Codex at launch">{atLaunch('codex')}</Fact>
        <Fact term="Exceptions">{assignment.exceptions.length}</Fact>
      </dl>
      {assignment.exceptions.length > 0 && (
        <dl className="permissions-facts">
          {exceptionEntries(assignment).map(({ entry, key }) => (
            <Fact key={key} term={toolWords(entry.tool)}>
              {describeExceptionScope(entry.scope, spaceName)} · {ruleWords(entry.rule)}
            </Fact>
          ))}
        </dl>
      )}
      {profile && (
        <dl className="permissions-facts">
          {TOOL_NAMES.map((tool) => (
            <Fact key={tool} term={toolWords(tool)}>
              {ruleWords(profile.rules[tool])}
            </Fact>
          ))}
        </dl>
      )}
    </>
  );
}
export interface AssignmentExceptionSeed {
  sessionId: string;
  tool: ToolName;
  scope: Scope;
}

function sameScope(a: Scope, b: Scope): boolean {
  if (a.kind === 'session' && b.kind === 'session') return a.sessionId === b.sessionId;
  if (a.kind === 'path' && b.kind === 'path') return folderKey(a.path) === folderKey(b.path);
  return false;
}

function ReplayPreview({
  draft,
  token,
  replayPolicy,
}: {
  draft: PreviewDraft;
  token: string;
  replayPolicy: ConduitMcpApi['replayPolicy'];
}) {
  const key = JSON.stringify([draft, token]);
  const current = useRef(key);
  const generation = useRef(0);
  if (current.current !== key) {
    current.current = key;
    generation.current++;
  }
  const [response, setResponse] = useState<{
    key: string;
    generation: number;
    result: ReplayResult | null;
  } | null>(null);
  const [pendingKey, setPendingKey] = useState<{ key: string; generation: number } | null>(null);
  const pending = pendingKey?.key === key && pendingKey.generation === generation.current;
  const result =
    response?.key === key && response.generation === generation.current
      ? response.result
      : undefined;
  const run = async () => {
    const runGeneration = ++generation.current;
    setPendingKey({ key, generation: runGeneration });
    setResponse(null);
    try {
      const value = await replayPolicy(draft, token);
      if (current.current === key && generation.current === runGeneration)
        setResponse({ key, generation: runGeneration, result: value });
    } catch {
      if (current.current === key && generation.current === runGeneration)
        setResponse({ key, generation: runGeneration, result: null });
    } finally {
      if (generation.current === runGeneration) setPendingKey(null);
    }
  };
  return (
    <section aria-label="Seven-day policy replay">
      <h3>Over the last seven days</h3>
      <p>Compare this draft with current policy using recorded facts. No requests are run.</p>
      <button
        type="button"
        className="btn btn--sm"
        disabled={pending}
        aria-busy={pending || undefined}
        onClick={() => void run()}
      >
        {pending && <IconWorking size={12} />}
        Compare Activity
      </button>
      <div role="status" aria-live="polite">
        {result?.ok && (
          <p>
            {result.changed} changed of {result.sampled} evaluated since {result.since}.{' '}
            {result.truncated ? 'The sample is limited to the newest 1,000 eligible entries. ' : ''}
            Skipped: {result.skipped.aggregate} aggregated, {result.skipped.legacy} without traces,{' '}
            {result.skipped.incomplete} incomplete, {result.skipped.remote} remote. Runtime
            conditions were not evaluated.
          </p>
        )}
        {result && !result.ok && (
          <p>
            {result.error === 'conflict'
              ? 'Permissions changed. Cancel and reopen this assignment.'
              : `Comparison unavailable (${result.error}).`}
          </p>
        )}
        {result === null && <p>Comparison unavailable. Try again.</p>}
      </div>
    </section>
  );
}

export type AgentStage = { kind: 'role'; profileId: ProfileId } | { kind: 'reset' };

interface StagedDrawer {
  body: ReactNode;
  actions: ReactNode;
}

function AgentDrawer({
  title,
  subtitle,
  badge,
  settingsPage,
  who,
  profile,
  profiles,
  changes,
  readOnly,
  error,
  onClose,
  onRoleChange,
  onEditChanges,
  settingsControls,
  onResetAll,
  onResetChange,
  inlineChange,
  details,
  agentDetails,
  footer,
  opener,
  phase,
  staged,
  check,
}: {
  title: string;
  subtitle: ReactNode;
  badge?: string;
  settingsPage: boolean;
  /** Whom the rule is about, as the sentences name them. */
  who: string;
  profile: Profile | undefined;
  profiles: readonly Profile[];
  changes: { key: string; index: number; tool: ToolName; text: string }[];
  readOnly: boolean;
  error: string | null;
  onClose(): void;
  onRoleChange(id: ProfileId): void;
  onEditChanges(): void;
  settingsControls?: ReactNode;
  onResetAll(): void;
  onResetChange(index: number): void;
  inlineChange?: ReactNode;
  details?: ReactNode;
  agentDetails?: ReactNode;
  footer?: ReactNode;
  opener?: HTMLElement;
  phase: string;
  staged: StagedDrawer | null;
  check: ReactNode;
}) {
  const groups = profile && (
    <div className="permissions-drawer__groups">
      {TOOL_GROUPS.map(({ group, tools }) => {
        const counts = groupCounts(profile, tools);
        return (
          <details key={group} className="permissions-drawer__group">
            <summary>
              <span className="permissions-drawer__groupname">{TOOLS_STR.group[group]}</span>
              <span className="permissions-drawer__summary">{groupText(counts)}</span>
              <span className="permissions-pill" data-state={groupState(counts)}>
                {ROLES_STR.pill[groupState(counts)]}
              </span>
            </summary>
            <ul>
              {tools.map((tool) => (
                <li key={tool}>
                  <code>{tool}</code>
                  <span data-decision={profile.rules[tool].decision}>
                    {ROLES_STR.decision[profile.rules[tool].decision]}
                  </span>
                </li>
              ))}
            </ul>
          </details>
        );
      })}
    </div>
  );
  return (
    <PermissionsDrawer
      title={title}
      badge={badge}
      subtitle={subtitle}
      closeLabel={STR.closeDrawer}
      closeGlyph={STR.closeGlyph}
      onClose={onClose}
      footer={staged?.actions ?? footer}
      opener={opener}
      scrollKey={phase}
    >
      {staged?.body ?? (
        <>
          <label
            className={settingsPage ? 'permission-role-line' : 'permissions-agents-drawer__role'}
          >
            {STR.role}
            <SelectField
              ariaLabel={STR.role}
              value={profile?.id ?? ''}
              options={profiles.map(({ id, name }) => ({ value: id, label: name }))}
              disabled={readOnly}
              onChange={(id) => onRoleChange(id as ProfileId)}
            />
          </label>
          {settingsControls}
          <div className="permissions-agents-drawer__summary">
            {settingsPage ? (
              <h4 className="permission-agent-heading">Changes</h4>
            ) : (
              <p>
                {changes.length > 0 && profile
                  ? STR.changesFrom(changes.length, profile.name)
                  : STR.changes(0)}
              </p>
            )}
            {changes.length > 0 && (
              <button
                type="button"
                className="btn btn--sm"
                disabled={readOnly}
                onClick={onResetAll}
              >
                {settingsPage && profile ? `Reset all to ${profile.name}` : STR.resetAll}
              </button>
            )}
          </div>
          {changes.length > 0 && (
            <ul className="permissions-agents-drawer__changes">
              {changes.map((change) => (
                <li key={change.key} className="permissions-agents-drawer__change">
                  <div>
                    <code>{change.tool}</code>
                    <span>{change.text}</span>
                  </div>
                  <button
                    type="button"
                    className="btn btn--sm"
                    disabled={readOnly}
                    aria-label={STR.resetChange(change.tool)}
                    onClick={() => onResetChange(change.index)}
                  >
                    {STR.reset}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {error && <p role="alert">{error}</p>}
          {inlineChange}
          {details}
          {groups &&
            (settingsPage ? (
              <details className="permissions-drawer__group">
                <summary className="permissions-agents-drawer__canhead">What it can do</summary>
                {groups}
              </details>
            ) : (
              <section aria-label={STR.canDo(who)}>
                <h4 className="permissions-agents-drawer__canhead">{STR.canDo(who)}</h4>
                {groups}
              </section>
            ))}
          {settingsPage ? (
            <details className="permissions-drawer__group permission-agent-check">
              <summary className="permissions-agents-drawer__canhead">Check a request</summary>
              {check}
            </details>
          ) : (
            check
          )}
          <details className="permissions-drawer__group">
            <summary className="permissions-drawer__link">{STR.advancedSettings}</summary>
            <button
              type="button"
              className="btn btn--sm"
              disabled={readOnly}
              onClick={onEditChanges}
            >
              {STR.editAssignment}
            </button>
          </details>
          {agentDetails && (
            <details className="permissions-drawer__group">
              <summary>Agent details</summary>
              {agentDetails}
            </details>
          )}
        </>
      )}
    </PermissionsDrawer>
  );
}

export function PermissionsAssignments({
  policy,
  sessions,
  mcp,
  serverConnected,
  exceptionSeed,
  onExceptionSeedConsumed,
  focusAgentKey,
  focusAgentStage,
  onFocusAgentSpent,
  onOpenActivity,
  onRelaunch,
  workspace,
  unreadable,
  machineName,
  controllers,
  sessionLabels,
  sessionRulesWritable,
  spaceName,
  onDirtyChange,
  stageAssignment,
  registerBack,
}: {
  policy: PolicyUiState;
  sessions: Session[];
  mcp: ConduitMcpApi;
  serverConnected: boolean;
  exceptionSeed?: AssignmentExceptionSeed | null;
  onExceptionSeedConsumed?: () => void;
  focusAgentKey?: string;
  /** With `focusAgentKey`: a change picked in the row menu (E1), staged and opened at Review. */
  focusAgentStage?: AgentStage;
  onFocusAgentSpent?(): void;
  onOpenActivity?: OpenSessionActivity;
  onRelaunch?(sessionId: string, generation: number | null): Promise<void>;
  machineName?: string;
  controllers?: readonly PermissionController[];
  sessionRulesWritable?: boolean;
  sessionLabels?: Readonly<Record<string, string>>;
  spaceName?(id: string): string;
  onDirtyChange?(dirty: boolean): void;
  stageAssignment?(point: AssignmentPoint, assignment: Assignment | null): boolean;
  /** Why another machine's newest rules can't be read. */
  unreadable?: string;
  workspace?: { onClose(): void; onOpenInSettings(): void; opener?: HTMLElement };
  registerBack(handler: BackHandler | null): void;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const [editing, setEditing] = useState<Edit | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [addingChange, setAddingChange] = useState(false);
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  const editorHeading = useRef<HTMLHeadingElement>(null);
  const reviewButton = useRef<HTMLButtonElement>(null);
  const drawer = useRef<HTMLDivElement>(null);
  const focusedReview = useRef<Review | null>(null);
  const editOpener = useRef<HTMLElement | null>(null);
  const restoreEditFocus = useRef(false);
  const editingRef = useRef(editing);
  editingRef.current = editing;
  const dirty =
    review !== null ||
    (editing !== null && JSON.stringify(editing.draft) !== JSON.stringify(editing.before));
  useDirty(dirty, onDirtyChange);
  const listReadOnly = policy.readOnly || !serverConnected;
  // Only session assignments depend on the session rules revision.
  const tokenFor = (point: AssignmentPoint) =>
    point.kind === 'session' ? policy.editToken : (mcp.portableToken ?? policy.editToken);
  const points: AssignmentPoint[] = [
    { kind: 'default' },
    ...CLI_KINDS.map((cli): AssignmentPoint => ({ kind: 'cli', cli })),
    ...(machineName ? Object.keys(policy.sessions) : sessions.map(({ id }) => id))
      .filter((id) => policy.sessions[id])
      .map((sessionId): AssignmentPoint => ({ kind: 'session', sessionId })),
  ];
  const peers = new Set(controllers?.map(({ machineId }) => machineId));
  for (const { point } of policy.assignments) if (point.kind === 'peer') peers.add(point.machineId);
  const peerPoints = [...peers].map((machineId): AssignmentPoint => ({ kind: 'peer', machineId }));
  const inherited = (point: AssignmentPoint) =>
    inheritedAt(
      policy,
      point,
      point.kind === 'peer' &&
        Boolean(controllers?.some(({ machineId }) => machineId === point.machineId)),
    );
  const displayedAssignment = (point: AssignmentPoint): Assignment => {
    const key = pointKey(point);
    if (editing && pointKey(editing.point) === key) return editing.draft;
    return assignmentAt(policy, point) ?? inherited(point);
  };
  const rowFor = (item: AssignmentPoint): AgentRow => {
    const name =
      item.kind === 'session'
        ? (sessionLabels?.[item.sessionId] ??
          sessions.find((session) => session.id === item.sessionId)?.name ??
          label(item))
        : label(item, controllers);
    return {
      point: item,
      key: pointKey(item),
      title: name,
      // A machine's name is its title; its id says nothing to a person.
      subtitle:
        item.kind === 'session'
          ? stageAssignment
            ? ''
            : item.sessionId
          : item.kind === 'peer'
            ? ''
            : label(item),
      program:
        item.kind === 'session' && stageAssignment
          ? (cliOf(policy, item.sessionId) ?? '—')
          : undefined,
      profile: profileFor(policy, displayedAssignment(item)),
      changes: assignmentAt(policy, item)?.exceptions.length ?? 0,
    };
  };
  const rows = [...points, ...peerPoints].map(rowFor);
  const selectedRow = rows.find((row) => row.key === selected);
  const openRow = editing ? rowFor(editing.point) : selectedRow;
  const openSessionId = openRow?.point.kind === 'session' ? openRow.point.sessionId : undefined;
  const readOnly = listReadOnly || (openSessionId !== undefined && sessionRulesWritable === false);
  const openSession = sessions.find((session) => session.id === openSessionId);
  const closeWorkspace = workspace?.onClose;
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const applyStageRef = useRef<((target: AssignmentPoint, stage: AgentStage) => void) | null>(null);
  const consumedFocus = useRef<string | undefined>(undefined);
  const focusPresent = focusAgentKey !== undefined && rows.some((row) => row.key === focusAgentKey);
  useEffect(() => {
    if (!focusAgentKey) {
      consumedFocus.current = undefined;
      return;
    }
    if (!focusPresent || consumedFocus.current === focusAgentKey) return;
    consumedFocus.current = focusAgentKey;
    setSelected(focusAgentKey);
    // Another agent's staged edit is dropped, as a row click drops it; the same agent's survives
    // a plain Customize… (no stage).
    if (
      focusAgentStage ||
      (editingRef.current && pointKey(editingRef.current.point) !== focusAgentKey)
    ) {
      setEditing(null);
      setReview(null);
    }
    const target = rowsRef.current.find((row) => row.key === focusAgentKey)?.point;
    if (target && focusAgentStage) applyStageRef.current?.(target, focusAgentStage);
    onFocusAgentSpent?.();
  }, [focusAgentKey, focusAgentStage, focusPresent, onFocusAgentSpent]);
  const consumedSeed = useRef<string | null>(null);
  useEffect(() => {
    if (!exceptionSeed) {
      consumedSeed.current = null;
      return;
    }
    const seedKey = JSON.stringify(exceptionSeed);
    if (consumedSeed.current === seedKey) return;
    consumedSeed.current = seedKey;
    const { sessionId, tool, scope } = exceptionSeed;
    const supported =
      (tool === 'close_session' && scope.kind === 'session') ||
      (tool === 'open_file' && scope.kind === 'path');
    if (
      readOnly ||
      !supported ||
      !sessions.some((session) => session.id === sessionId) ||
      !policy.sessions[sessionId]
    ) {
      setError('This Activity entry cannot seed a local assignment.');
      onExceptionSeedConsumed?.();
      return;
    }
    const target: AssignmentPoint = { kind: 'session', sessionId };
    const before = structuredClone(assignmentAt(policy, target) ?? inheritedAt(policy, target));
    const matches = before.exceptions
      .map((entry, index) => ({ entry, index }))
      .filter(({ entry }) => entry.tool === tool && sameScope(entry.scope, scope));
    if (matches.length > 1) {
      setError('This assignment has multiple exceptions for that target. Edit them directly.');
      onExceptionSeedConsumed?.();
      return;
    }
    const exceptions =
      matches.length === 1
        ? before.exceptions.map((entry, index) =>
            index === matches[0].index
              ? { ...entry, rule: { ...entry.rule, decision: 'allow' as const } }
              : entry,
          )
        : [
            ...before.exceptions,
            { tool, scope: structuredClone(scope), rule: { decision: 'allow' as const } },
          ];
    setSelected(pointKey(target));
    setReview(null);
    setEditing({
      point: target,
      before,
      draft: { ...structuredClone(before), exceptions },
      token: policy.editToken,
    });
    setError(null);
    onExceptionSeedConsumed?.();
  }, [exceptionSeed, onExceptionSeedConsumed, policy, readOnly, sessions]);
  // Esc ladder, spec 2026-11-18-mcp-full-screen §2.
  useEffect(() => {
    registerBack(() => {
      if (pending) return true;
      if (review) {
        setReview(null);
        setError(null);
        return true;
      }
      if (closeWorkspace) {
        closeWorkspace();
        return true;
      }
      if (editing) {
        restoreEditFocus.current = true;
        setEditing(null);
        setError(null);
        return true;
      }
      if (selectedRow) {
        setSelected(null);
        return true;
      }
      return false;
    });
    return () => registerBack(null);
  }, [registerBack, pending, review, editing, selectedRow, closeWorkspace]);
  useLayoutEffect(() => {
    const previous = focusedReview.current;
    focusedReview.current = review;
    // A heading is focusable even if the review request is still settling and its actions are disabled.
    if (review && review !== previous) reviewHeading.current?.focus();
    else if (!review && previous && editing) {
      const button = reviewButton.current;
      (button && !button.disabled ? button : editorHeading.current)?.focus();
    }
    if (!editing && restoreEditFocus.current) {
      restoreEditFocus.current = false;
      const opener = editOpener.current;
      (opener?.isConnected && !opener.matches(':disabled')
        ? opener
        : drawer.current?.querySelector<HTMLElement>('.permissions-drawer__title')
      )?.focus();
      editOpener.current = null;
    }
  }, [editing, review]);
  const checkSessions = sessions
    .filter((session) => policy.sessions[session.id])
    .map((session) => ({ id: session.id, label: session.name }));

  const start = (target: AssignmentPoint, profileId?: ProfileId, inline = false): Edit => {
    if (!editing || pointKey(editing.point) !== pointKey(target)) {
      const active = document.activeElement;
      editOpener.current =
        active instanceof HTMLElement && active !== document.body ? active : null;
    }
    const current = assignmentAt(policy, target) ?? inherited(target);
    const edit: Edit = {
      point: target,
      draft: { ...structuredClone(current), ...(profileId ? { profileId } : {}) },
      before: structuredClone(current),
      token: tokenFor(target),
      inline,
    };
    setEditing(edit);
    setSelected(pointKey(target));
    setReview(null);
    setError(null);
    return edit;
  };
  const requestReview = async (candidate: Assignment | null, from: Edit | null = editing) => {
    if (!from) return;
    const frozen = candidate === null ? null : structuredClone(candidate);
    if (stageAssignment) {
      if (stageAssignment(from.point, frozen)) setEditing(null);
      return;
    }
    setPending(true);
    setError(null);
    try {
      const result = await mcp.reviewLocalPolicy(
        { kind: 'assignment', point: from.point, assignment: frozen },
        from.token,
      );
      if (editingRef.current !== from) return;
      if (!result?.ok) {
        setError(`Could not review permissions (${result?.error ?? 'timeout'}).`);
        return;
      }
      const sessionId = from.point.kind === 'session' ? from.point.sessionId : undefined;
      const session = sessions.find((current) => current.id === sessionId);
      const runtime = session?.runtime;
      const remoteGeneration = sessionId ? mcp.nativeGeneration?.(sessionId) : undefined;
      const generation =
        remoteGeneration !== undefined
          ? remoteGeneration
          : runtime?.spawn === 'live'
            ? runtime.generation
            : null;
      const canRelaunch =
        onRelaunch &&
        sessionId &&
        result.requiresNativeReview &&
        mcp.state?.native[sessionId]?.next.status === 'available' &&
        policy.sessions[sessionId]?.launchedCli != null &&
        (remoteGeneration !== undefined || runtime?.spawn === 'none' || generation !== null);
      setReview({
        ...from,
        candidate: frozen,
        after: structuredClone(frozen ?? inherited(from.point)),
        ...(result.requiresNativeReview ? { digest: result.digest } : {}),
        ...(canRelaunch && sessionId ? { nativeRelaunch: { sessionId, generation } } : {}),
      });
    } catch {
      if (editingRef.current === from) setError('Could not review permissions.');
    } finally {
      setPending(false);
    }
  };
  const restart = review?.nativeRelaunch;
  const launchChanged =
    restart !== undefined &&
    (mcp.nativeGeneration
      ? mcp.nativeGeneration(restart.sessionId)
      : (openSession?.runtime?.generation ?? null)) !== restart.generation;
  const save = async (relaunch = false) => {
    if (!review || review.token !== tokenFor(review.point) || launchChanged) {
      setError('Permissions changed. Cancel and review again.');
      return;
    }
    setPending(true);
    setError(null);
    try {
      const result = await mcp.saveAssignment(
        review.point,
        review.candidate,
        review.token,
        review.digest,
      );
      if (result && !result.ok && result.error === 'canceled') return;
      if (!result?.ok)
        setError(
          result?.error === 'no-answer'
            ? STR.maybeSaved
            : `Could not save permissions (${result?.error ?? 'timeout'}).`,
        );
      else {
        if (!workspace) restoreEditFocus.current = true;
        setReview(null);
        setEditing(null);
        if (relaunch && restart && onRelaunch) {
          try {
            await onRelaunch(restart.sessionId, restart.generation);
          } catch (failure) {
            setError(
              `Saved, but could not relaunch: ${failure instanceof Error ? failure.message : String(failure)}`,
            );
            return;
          }
        }
        closeWorkspace?.();
      }
    } catch {
      setError('Could not save permissions.');
    } finally {
      setPending(false);
    }
  };
  const currentDraft = review ?? editing;
  const stale =
    launchChanged || (currentDraft !== null && currentDraft.token !== tokenFor(currentDraft.point));
  const conflict = machineName && stale && (
    <ConflictLine
      machine={machineName}
      state={{
        kind: 'stale',
        current: null,
        onApplyMine: () => {
          const previous = review ?? editing;
          if (!previous || readOnly || pending) return;
          const rebased = start(previous.point, undefined, previous.inline);
          const next = { ...rebased, draft: previous.draft };
          setEditing(next);
          if (review) void requestReview(review.candidate, next);
        },
        onUseTheirs: () => {
          setEditing(null);
          setReview(null);
          setError(null);
        },
      }}
    />
  );
  const reviewing = review ? (
    <section className="permissions-stack">
      <div className="permissions-review-heading">
        <h3 ref={reviewHeading} tabIndex={-1}>
          Review assignment · {label(review.point, controllers)}
        </h3>
        <button
          type="button"
          className="btn"
          disabled={pending}
          onClick={() => {
            setReview(null);
            setError(null);
          }}
        >
          {STR.back}
        </button>
      </div>
      <h3>Before</h3>
      {facts(policy, review.before, spaceName)}
      <h3>After</h3>
      {facts(policy, review.after, spaceName)}
      {!stale && (
        <>
          <PermissionsCheckRequest
            sessions={checkSessions}
            draft={{ point: review.point, assignment: review.candidate }}
            expectedToken={review.token}
            previewPolicy={mcp.previewPolicy}
          />
          <ReplayPreview
            draft={{ point: review.point, assignment: review.candidate }}
            token={review.token}
            replayPolicy={mcp.replayPolicy}
          />
        </>
      )}
      {review.digest && (
        <p>Confirming authorizes the reviewed native mode changes for future launches.</p>
      )}
      {review.nativeRelaunch && (
        <p>
          {openSession?.busy
            ? 'This session is busy. Relaunch later is recommended.'
            : 'You can relaunch now to apply the native mode.'}
        </p>
      )}
      {conflict || (stale && <p role="alert">Permissions changed. Cancel and review again.</p>)}
      {error && <p role="alert">{error}</p>}
    </section>
  ) : null;
  const reviewActions = (
    <>
      <button
        type="button"
        className={review?.nativeRelaunch && !openSession?.busy ? 'btn' : 'btn btn--primary'}
        disabled={pending || readOnly || stale}
        onClick={() => void save()}
      >
        {review?.nativeRelaunch ? 'Apply, relaunch later' : STR.confirm}
      </button>
      {review?.nativeRelaunch && (
        <button
          type="button"
          className={openSession?.busy ? 'btn' : 'btn btn--primary'}
          disabled={pending || readOnly || stale}
          onClick={() => void save(true)}
        >
          Apply and relaunch
        </button>
      )}
    </>
  );
  const editor = (() => {
    if (!editing || editing.inline) return null;
    const session =
      editing.point.kind === 'session'
        ? sessions.find(
            (item) => item.id === (editing.point.kind === 'session' ? editing.point.sessionId : ''),
          )
        : undefined;
    const disabled = readOnly || pending || stale;
    const update = (draft: Assignment) => setEditing({ ...editing, draft });
    return (
      <section className="permissions-stack">
        <h3 ref={editorHeading} tabIndex={-1}>
          Edit assignment · {label(editing.point, controllers)}
        </h3>
        {conflict ||
          (stale && <p role="alert">Permissions changed. Cancel and reopen this assignment.</p>)}
        {error && <p role="alert">{error}</p>}
        <div className="permissions-fields">
          <label className="permissions-field">
            Role
            <SelectField
              ariaLabel="Role"
              value={editing.draft.profileId}
              options={policy.profiles.map(({ id, name }) => ({ value: id, label: name }))}
              disabled={disabled}
              onChange={(id) => update({ ...editing.draft, profileId: id as ProfileId })}
            />
          </label>
          <label className="permissions-field">
            <input
              type="checkbox"
              checked={editing.draft.onScreenOnly}
              disabled={disabled}
              onChange={(event) => update({ ...editing.draft, onScreenOnly: event.target.checked })}
            />
            On-screen only
          </label>
          <label className="permissions-field">
            <input
              type="checkbox"
              checked={editing.draft.applyNative === true}
              disabled={disabled}
              onChange={(event) => update({ ...editing.draft, applyNative: event.target.checked })}
            />
            Apply role native modes at future launch
          </label>
        </div>
        {session ? (
          <SessionPermissionExceptions
            session={session}
            assignment={editing.draft}
            disabled={disabled}
            onChange={update}
          />
        ) : (
          <PermissionsAssignmentExceptions
            spaceName={spaceName}
            assignment={editing.draft}
            disabled={disabled}
            onChange={update}
          />
        )}
        {!stale && (
          <>
            <PermissionsCheckRequest
              sessions={checkSessions}
              draft={{ point: editing.point, assignment: editing.draft }}
              expectedToken={editing.token}
              previewPolicy={mcp.previewPolicy}
            />
            <ReplayPreview
              draft={{ point: editing.point, assignment: editing.draft }}
              token={editing.token}
              replayPolicy={mcp.replayPolicy}
            />
          </>
        )}
      </section>
    );
  })();
  const editorActions = editing ? (
    <>
      {assignmentAt(policy, editing.point) && (
        <button
          type="button"
          className="btn permissions-drawer__lead"
          disabled={readOnly || pending || stale}
          onClick={() => void requestReview(null)}
        >
          {STR.reviewReset}
        </button>
      )}
      <button
        type="button"
        className="btn"
        disabled={pending}
        onClick={() => {
          restoreEditFocus.current = true;
          setEditing(null);
          setError(null);
        }}
      >
        {STR.cancel}
      </button>
      <button
        type="button"
        ref={reviewButton}
        className="btn btn--primary"
        disabled={readOnly || pending || stale}
        onClick={() => void requestReview(editing.draft)}
      >
        {stageAssignment ? 'Stage change' : 'Review changes'}
      </button>
    </>
  ) : null;
  const staged: StagedDrawer | null = reviewing
    ? { body: reviewing, actions: reviewActions }
    : editor
      ? { body: editor, actions: editorActions }
      : null;
  const whoOf = (row: AgentRow) =>
    row.point.kind === 'peer' ? STR.agentsFrom(row.title) : STR.thisAgent;
  const changesFor = (row: AgentRow) => {
    const assignment = editing?.inline ? editing.draft : assignmentAt(policy, row.point);
    const profile = assignment ? profileFor(policy, assignment) : row.profile;
    if (!assignment || !profile) return [];
    const { rules, name: roleName } = profile;
    const point = row.point;
    const session =
      point.kind === 'session' ? sessions.find(({ id }) => id === point.sessionId) : undefined;
    return exceptionEntries(assignment).map(({ entry, key, index }) => {
      const before = ROLES_STR.decision[rules[entry.tool].decision];
      const after = ROLES_STR.decision[entry.rule.decision ?? rules[entry.tool].decision];
      const scope = entry.scope;
      const where =
        scope.kind === 'space' && scope.projectId === session?.projectId
          ? 'This space'
          : describeExceptionScope(scope, spaceName);
      return {
        key,
        index,
        tool: entry.tool,
        text: stageAssignment
          ? `${after} · ${where}`
          : STR.changeLine(roleName, before, whoOf(row), after),
      };
    });
  };
  const updateInline = (target: AssignmentPoint, update: (draft: Assignment) => Assignment) => {
    if (stageAssignment) {
      stageAssignment(target, update(displayedAssignment(target)));
      return;
    }
    const edit = editing?.inline ? editing : start(target, undefined, true);
    setEditing({ ...edit, draft: update(edit.draft) });
    setError(null);
  };
  const selectRole = (target: AssignmentPoint, profileId: ProfileId) => {
    if (stageAssignment) updateInline(target, (draft) => ({ ...draft, profileId }));
    else start(target, profileId);
  };
  const resetAll = (target: AssignmentPoint) => {
    if (stageAssignment) {
      updateInline(target, (draft) => ({ ...draft, exceptions: [] }));
      return;
    }
    const edit = start(target, undefined, Boolean(workspace));
    const cleared = { ...edit, draft: { ...edit.draft, exceptions: [] } };
    setEditing(cleared);
    void requestReview(cleared.draft, cleared);
  };
  const resetChange = (target: AssignmentPoint, index: number) => {
    if (stageAssignment) {
      updateInline(target, (draft) => ({
        ...draft,
        exceptions: draft.exceptions.filter((_, position) => position !== index),
      }));
      return;
    }
    const edit = start(target);
    const trimmed = {
      ...edit,
      draft: { ...edit.draft, exceptions: edit.draft.exceptions.filter((_, i) => i !== index) },
    };
    setEditing(trimmed);
    void requestReview(trimmed.draft, trimmed);
  };
  applyStageRef.current = (target, stage) => {
    if (readOnly) return;
    if (stage.kind === 'reset') {
      resetAll(target);
      return;
    }
    const edit = start(target, stage.profileId, Boolean(workspace));
    void requestReview(edit.draft, edit);
  };
  const closeDrawer = () => {
    if (pending && closeWorkspace) return;
    if (closeWorkspace) {
      closeWorkspace();
      return;
    }
    setSelected(null);
    setEditing(null);
    setReview(null);
    setError(null);
    setAddingChange(false);
  };
  const drawerFooter = (workspace || editing?.inline) && (
    <>
      <button type="button" className="btn" disabled={pending} onClick={closeDrawer}>
        Cancel
      </button>
      <button
        ref={reviewButton}
        type="button"
        className="btn btn--primary"
        disabled={!editing || pending || readOnly || stale}
        onClick={() => editing && void requestReview(editing.draft)}
      >
        Review
      </button>
    </>
  );
  const drawerAssignment = openRow
    ? editing?.inline
      ? editing.draft
      : (assignmentAt(policy, openRow.point) ?? inherited(openRow.point))
    : undefined;
  const agentDetails = openSession && openRow && (
    <SessionPermissionsDetails
      key={`details:${openSession.id}`}
      session={openSession}
      mcp={mcp}
      policy={policy}
      machineName={machineName}
      unreadable={unreadable}
      onOpenActivity={onOpenActivity}
      showApplyNative={!stageAssignment}
      applyNative={drawerAssignment?.applyNative === true}
      onApplyNativeChange={
        readOnly || pending || stale
          ? undefined
          : (applyNative) => updateInline(openRow.point, (draft) => ({ ...draft, applyNative }))
      }
    />
  );
  const drawerProfile = editing?.inline ? profileFor(policy, editing.draft) : openRow?.profile;
  const revokeWithUndo: ConduitMcpApi['revokeGrant'] = async (id) => {
    const grant = policy.grants.find((entry) => entry.id === id);
    if (!grant) return false;
    const result = await mcp.grantLifecycle({
      kind: 'revoke',
      id,
      revision: grant.lifecycleRevision ?? 0,
      expectedToken: mcp.state?.policy.editToken ?? policy.editToken,
    });
    if (!result?.ok) return false;
    const token = result.undoToken;
    if (token)
      pushToast({
        variant: 'info',
        message: 'Grant revoked',
        action: {
          label: 'Undo',
          run: () =>
            void mcp.grantLifecycle({ kind: 'undo', token }).then(
              (answer) => {
                if (!answer?.ok)
                  pushToast({ variant: 'error', message: 'Could not restore the grant.' });
              },
              () => {
                pushToast({ variant: 'error', message: 'Could not restore the grant.' });
              },
            ),
        },
      });
    return true;
  };
  const handle = openSession ? mcp.state?.sessions[openSession.id]?.handle : undefined;
  const subtitle = openSession
    ? [handle ?? machineName ?? openSession.id, cliOf(policy, openSession.id)]
        .filter(Boolean)
        .join(' · ')
    : openRow?.subtitle;
  return (
    <>
      {error && !openRow && <p role="alert">{error}</p>}
      <div className={workspace ? 'workspace-permissions__layout' : 'permissions-roles'}>
        {!workspace && (
          <PermissionsAgentsList
            rows={rows}
            machineName={machineName}
            showControllers={controllers !== undefined || machineName !== undefined}
            sessionRulesWritable={sessionRulesWritable}
            profiles={policy.profiles}
            selectedKey={openRow?.key ?? null}
            readOnly={listReadOnly || pending}
            settingsPage={Boolean(stageAssignment)}
            newAgentRole={displayedAssignment({ kind: 'default' }).profileId}
            onNewAgentRole={(id) => selectRole({ kind: 'default' }, id)}
            onSelect={(row) => {
              setSelected(row.key);
              setEditing(null);
              setReview(null);
              setError(null);
              setAddingChange(false);
            }}
            onRoleChange={(row, id) => selectRole(row.point, id)}
          />
        )}
        {openRow && (
          <div
            ref={drawer}
            className={workspace ? 'workspace-permissions__side' : 'permissions-roles__side'}
          >
            <AgentDrawer
              key={openRow.key}
              title={openRow.title}
              settingsPage={Boolean(stageAssignment)}
              badge={
                stageAssignment && openSessionId
                  ? (cliOf(policy, openSessionId) ?? undefined)
                  : undefined
              }
              who={whoOf(openRow)}
              subtitle={
                workspace ? (
                  <>
                    {subtitle} ·{' '}
                    <button
                      type="button"
                      className="permissions-drawer__link"
                      disabled={pending}
                      onClick={workspace.onOpenInSettings}
                    >
                      {STR.openInAgents}
                    </button>
                  </>
                ) : stageAssignment ? undefined : (
                  subtitle
                )
              }
              profile={drawerProfile}
              profiles={policy.profiles}
              changes={changesFor(openRow)}
              readOnly={readOnly || pending || stale}
              error={stale ? 'Permissions changed. Cancel and reopen this assignment.' : error}
              onClose={closeDrawer}
              opener={workspace?.opener}
              footer={drawerFooter || undefined}
              onRoleChange={(id) =>
                workspace || editing?.inline
                  ? updateInline(openRow.point, (draft) => ({ ...draft, profileId: id }))
                  : selectRole(openRow.point, id)
              }
              settingsControls={
                stageAssignment &&
                drawerAssignment && (
                  <>
                    <ItemRow
                      name="On-screen only"
                      control={
                        <Toggle
                          ariaLabel="On-screen only"
                          value={drawerAssignment.onScreenOnly}
                          disabled={readOnly || pending || stale}
                          onChange={(onScreenOnly) =>
                            updateInline(openRow.point, (draft) => ({ ...draft, onScreenOnly }))
                          }
                        />
                      }
                    />
                    {openSessionId &&
                      mcp.state?.native[openSessionId]?.next.status === 'available' && (
                        <ItemRow
                          name="Use the role’s mode at launch"
                          control={
                            <Toggle
                              ariaLabel="Use the role’s mode at launch"
                              value={drawerAssignment.applyNative === true}
                              disabled={readOnly || pending || stale}
                              onChange={(applyNative) =>
                                updateInline(openRow.point, (draft) => ({ ...draft, applyNative }))
                              }
                            />
                          }
                        />
                      )}
                  </>
                )
              }
              onEditChanges={() => {
                if (editing?.inline) setEditing({ ...editing, inline: false });
                else start(openRow.point);
              }}
              onResetAll={() =>
                workspace || editing?.inline
                  ? updateInline(openRow.point, (draft) => ({ ...draft, exceptions: [] }))
                  : resetAll(openRow.point)
              }
              onResetChange={(index) =>
                workspace || editing?.inline
                  ? updateInline(openRow.point, (draft) => ({
                      ...draft,
                      exceptions: draft.exceptions.filter((_, i) => i !== index),
                    }))
                  : resetChange(openRow.point, index)
              }
              inlineChange={
                openSession &&
                (addingChange ? (
                  <SessionPermissionAddChange
                    key={openSession.id}
                    session={openSession}
                    role={drawerProfile}
                    disabled={readOnly || pending || stale}
                    onCancel={() => setAddingChange(false)}
                    onAdd={(entry) => {
                      updateInline(openRow.point, (draft) => ({
                        ...draft,
                        exceptions: [...draft.exceptions, entry],
                      }));
                      setAddingChange(false);
                    }}
                  />
                ) : (
                  <button
                    type="button"
                    className={
                      stageAssignment
                        ? 'permission-agent-add'
                        : 'btn btn--sm permissions-agents-drawer__add'
                    }
                    disabled={readOnly || pending || stale}
                    onClick={() => setAddingChange(true)}
                  >
                    {stageAssignment && <IconChevron size={12} />}
                    Add a change
                  </button>
                ))
              }
              details={
                openSession && (
                  <>
                    <SessionActiveGrants
                      key={`grants:${openSession.id}`}
                      sessionId={openSession.id}
                      policy={policy}
                      readOnly={readOnly}
                      compact={Boolean(stageAssignment)}
                      revokeGrant={stageAssignment ? revokeWithUndo : mcp.revokeGrant}
                    />
                    {!stageAssignment && agentDetails}
                  </>
                )
              }
              agentDetails={stageAssignment ? agentDetails : null}
              phase={review ? 'review' : editor ? 'editor' : 'overview'}
              staged={staged}
              check={
                <PermissionsCheckRequest
                  sessions={checkSessions}
                  fixedSessionId={stageAssignment ? openSessionId : undefined}
                  draft={null}
                  expectedToken={policy.editToken}
                  previewPolicy={mcp.previewPolicy}
                />
              }
            />
          </div>
        )}
      </div>
    </>
  );
}
