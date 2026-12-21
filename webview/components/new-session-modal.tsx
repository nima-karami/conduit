import {
  type KeyboardEvent,
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'react';
import type { AgentOp } from '../../src/contracts/link-protocol';
import type { RemoteAgentReply } from '../../src/contracts/server-protocol';
import { folderKey } from '../../src/folder-key';
import type { DroppedRoot } from '../../src/folder-validation';
import { preferredShellId, rankLaunchers } from '../../src/launchers';
import {
  type NewSessionPrefill,
  type SeedContext,
  seedNewSession,
} from '../../src/new-session-seed';
import type { OsOpenPicker, OsOpenWindow } from '../../src/os-open';
import type { PlacementConfirm } from '../../src/placement';
import { type HostToWebview, MAX_PROBE_PATHS, type ProjectMoveRefusal } from '../../src/protocol';
import { post } from '../bridge';
import { requestHost, requestHostUntilAbort } from '../host-request';
import {
  initialNewSessionState,
  type LaunchPreviewView,
  MAX_DIALOG_FOLDERS,
  type NewSessionAction,
  type NewSessionState,
  reduceNewSession,
  startBlock,
} from '../new-session-state';
import { placementPrompt } from '../placement-confirm';
import type { NewSessionMachineOption } from '../remote-sessions';
import {
  briefAnnouncement,
  briefRequestOf,
  briefStartBlock,
  initialBriefState,
  reduceBrief,
} from '../role-brief-state';
import { BRIEF_STR } from '../role-brief-strings';
import { SERVICE_UNAVAILABLE_COPY } from '../server-unavailable';
import { ConfirmDialog, type ConfirmState } from './confirm-dialog';
import { ModalLayer } from './modal-layer';
import { NewSessionFolders } from './new-session-folders';
import { NewSessionLaunchRow } from './new-session-launch-row';
import { NewSessionMachine } from './new-session-machine';
import { NewSessionPreview } from './new-session-preview';
import { NewSessionProjectChip } from './new-session-project-chip';
import { NewSessionRoleBrief } from './new-session-role-brief';
import type { RemoteFolderListing } from './remote-folder-picker';
import { SelectField } from './select-field';

const REPLY_TIMEOUT_MS = 5000;
const PICK_TIMEOUT_MS = 30 * 60_000;
// Typing a path must not hit the disk per keystroke.
const PROBE_DEBOUNCE_MS = 250;

type OpenRepoError = NonNullable<Extract<HostToWebview, { type: 'openRepo:result' }>['error']>;
/** mf-new-session plan, Spec staleness §3.2: one copy per mf-model error. */
const START_ERROR: Record<OpenRepoError, string> = {
  'server-unavailable': SERVICE_UNAVAILABLE_COPY,
  'home-missing': 'home folder not found',
  'invalid-path': 'home is not a folder',
  'unknown-agent': 'launcher is no longer available',
  ...BRIEF_STR.errors,
};

export interface NewSessionModalProps {
  prefill: NewSessionPrefill;
  ctx: SeedContext;
  osOpen?: OsOpenPicker;
  serverConnected?: boolean;
  onClose: () => void;
  onStarted: (sessionId: string, dropped: DroppedRoot[]) => void;
  remote?: {
    machines: readonly NewSessionMachineOption[];
    list(machine: string, path: string | null): Promise<RemoteFolderListing | null>;
    startOn(machine: string, op: Extract<AgentOp, { op: 'start' }>): Promise<RemoteAgentReply>;
    onStarted(machine: string, sessionId: string, dropped: string[]): void;
  };
}

export function NewSessionModal({
  prefill,
  ctx,
  osOpen,
  serverConnected = true,
  onClose,
  onStarted,
  remote,
}: NewSessionModalProps) {
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;
  const [state, dispatch] = useReducer(
    (s: NewSessionState, a: NewSessionAction) => reduceNewSession(s, a, ctxRef.current),
    undefined,
    () => initialNewSessionState(seedNewSession(prefill, ctx)),
  );
  const machineId = state.machineId;
  const machine = remote?.machines.find((candidate) => candidate.id === machineId);
  const listOn = remote?.list;
  const listRemote = useCallback(
    (path: string | null) =>
      machineId && listOn ? listOn(machineId, path) : Promise.resolve(null),
    [listOn, machineId],
  );
  const keepBrief = useRef(prefill.machineId !== undefined);
  const [brief, dispatchBrief] = useReducer(reduceBrief, undefined, initialBriefState);
  const briefSeq = useRef(0);
  const probeSeq = useRef(0);
  const [preview, setPreview] = useState<LaunchPreviewView>({ loading: false });
  // The folder probe's refusal; a start refusal arrives as startError instead.
  const [probeUnavailable, setProbeUnavailable] = useState(false);
  const frameRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const reasonId = useId();
  const probed = useRef(new Set<string>());
  const folderProbeController = useRef<AbortController | null>(null);
  const previewSeq = useRef(0);
  const startingRef = useRef(false);
  const startButton = useRef<HTMLButtonElement>(null);
  const restoreStart = useRef(false);
  const [placementDialog, setPlacementDialog] = useState<ConfirmState | null>(null);
  const [existingSessionId, setExistingSessionId] = useState(osOpen?.selectedSessionId ?? '');
  const [destination, setDestination] = useState<OsOpenWindow>(osOpen?.window ?? 'this');

  // Ids only: the seed is never recomputed mid-edit (spec §4 "State updates mid-edit").
  // biome-ignore lint/correctness/useExhaustiveDependencies: each new ctx is the trigger.
  useEffect(() => {
    dispatch({ type: 'revalidate' });
  }, [ctx, machineId]);

  useEffect(() => {
    post({ type: 'launchers:rescan' });
    if (osOpen) {
      frameRef.current?.focus();
      return;
    }
    // In priority order: one selector list would match whichever comes first in the DOM.
    const frame = frameRef.current;
    const target = ['.ns-pill[aria-checked="true"]', '.ns-pill', '.ns-folders__add']
      .map((sel) => frame?.querySelector<HTMLElement>(sel))
      .find(Boolean);
    target?.focus();
  }, [osOpen]);

  useEffect(() => {
    if (machineId) return;
    const controller = new AbortController();
    const keys = probed.current;
    folderProbeController.current = controller;
    return () => {
      controller.abort();
      keys.clear();
    };
  }, [machineId]);

  useEffect(() => {
    const signal = folderProbeController.current?.signal;
    if (machineId || !signal) return;
    const fresh = state.folders.filter((f) => !probed.current.has(folderKey(f)));
    for (const f of fresh) probed.current.add(folderKey(f));
    for (let i = 0; i < fresh.length; i += MAX_PROBE_PATHS) {
      const paths = fresh.slice(i, i + MAX_PROBE_PATHS);
      void requestHostUntilAbort(
        (requestId) => ({ type: 'folder:probe', requestId, paths }),
        ['folder:probeResult'],
        signal,
      ).then((reply) => {
        if (!reply || signal.aborted) return;
        setProbeUnavailable(reply.error === 'server-unavailable');
        // Unprobed, so the next folder edit after a reconnect asks again.
        if (reply.error) {
          for (const p of paths) probed.current.delete(folderKey(p));
          dispatch({ type: 'probeFailed', paths });
        } else {
          for (const result of reply.results) {
            if (result.branchUnreadable || result.folderUnreadable)
              probed.current.delete(folderKey(result.path));
          }
          dispatch({ type: 'probed', results: reply.results });
        }
      });
    }
  }, [state.folders, machineId]);

  useEffect(() => {
    const seq = ++briefSeq.current;
    if (machineId) {
      dispatchBrief({ type: 'remoteLauncher' });
      return;
    }
    dispatchBrief({ type: 'launcherChanged', preserve: keepBrief.current });
    const agentId = state.agentId;
    void requestHost(
      (requestId) => ({ type: 'brief:agentPreview', requestId, agentId }),
      ['brief:agentPreviewed'],
      REPLY_TIMEOUT_MS,
    ).then((reply) => {
      // Latest launcher wins; a superseded launcher's answer must not unlock this one's section.
      if (seq !== briefSeq.current) return;
      if (!reply) {
        dispatchBrief({ type: 'previewFailed' });
        return;
      }
      const { type: _type, requestId: _id, ...rest } = reply;
      dispatchBrief({ type: 'agentPreviewed', ...rest });
    });
  }, [state.agentId, machineId]);

  const briefReq = briefRequestOf(brief);
  const briefOn = briefReq !== undefined && briefReq.kind !== 'none';

  useEffect(() => {
    const seq = ++probeSeq.current;
    const path = brief.path.trim();
    if (brief.mode !== 'file' || path === '') return;
    const timer = setTimeout(() => {
      void requestHost(
        (requestId) => ({ type: 'brief:probe', requestId, path }),
        ['brief:probed'],
        REPLY_TIMEOUT_MS,
      ).then((reply) => {
        if (seq !== probeSeq.current) return;
        dispatchBrief(
          reply
            ? { type: 'probed', ok: reply.ok, bytes: reply.bytes, error: reply.error }
            : { type: 'probed', ok: false, error: 'brief-unreadable' },
        );
      });
    }, PROBE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [brief.mode, brief.path]);

  const browseBrief = async () => {
    const reply = await requestHost(
      (requestId) => ({ type: 'file:pick', requestId, title: BRIEF_STR.browseName }),
      ['file:picked'],
      PICK_TIMEOUT_MS,
    );
    if (reply?.path) dispatchBrief({ type: 'setPath', path: reply.path });
  };

  useEffect(() => {
    const [home, ...roots] = state.folders;
    const seq = ++previewSeq.current;
    if (home === undefined || machineId) {
      setPreview({ loading: false });
      return;
    }
    setPreview((p) => ({ ...p, loading: true }));
    void requestHost(
      (requestId) => ({
        type: 'launch:preview',
        requestId,
        agentId: state.agentId,
        home,
        roots,
        ...(briefOn ? { brief: true } : {}),
      }),
      ['launch:previewResult'],
      REPLY_TIMEOUT_MS,
    ).then((reply) => {
      // Latest request wins; an older reply landing late is dropped (spec §4).
      if (seq !== previewSeq.current) return;
      // A timed-out reply must not leave the previous folders' result standing in for these.
      if (!reply) {
        setPreview({ loading: false });
        return;
      }
      const { type: _type, requestId: _id, ...result } = reply;
      setPreview({ result, loading: false });
    });
  }, [state.agentId, state.folders, briefOn, machineId]);

  const agents = useMemo(() => [...ctx.agents], [ctx.agents]);
  const launchers = useMemo(() => [...ctx.launchers], [ctx.launchers]);
  const ranking = useMemo(
    () => rankLaunchers(agents, launchers, preferredShellId(launchers, ctx.defaultAgentId)),
    [agents, launchers, ctx.defaultAgentId],
  );
  const unavailable = osOpen && (!serverConnected || agents.length === 0);
  const block = unavailable
    ? { reason: 'No terminals available' }
    : existingSessionId
      ? null
      : machineId
        ? state.launchUnconfirmed
          ? { reason: 'Check the agent row on the linked machine' }
          : !machine || machine.unavailable
            ? { reason: 'The machine is unavailable' }
            : !machine.agents.some((agent) => agent.id === state.agentId)
              ? { reason: 'Choose an agent' }
              : state.folders.length === 0
                ? { reason: 'Add a folder to start' }
                : briefStartBlock(brief, undefined)
        : (startBlock(state, preview, agents) ??
          briefStartBlock(brief, preview.result?.briefBlocked));
  const label =
    (machineId ? machine?.agents : agents)?.find((a) => a.id === state.agentId)?.label ??
    state.agentId;
  const starting = state.phase === 'starting';

  const showPlacement = (
    refusal: Extract<ProjectMoveRefusal, { reason: 'needs_confirmation' }>,
    projectId: string | null,
    retry: (confirm: PlacementConfirm) => void,
  ) => {
    const name =
      ctx.projects.find((project) => project.id === projectId)?.name ??
      state.pendingProjectName ??
      'No space';
    const prompt = placementPrompt(refusal, label, name);
    setPlacementDialog({
      title: `Start in “${name}”?`,
      message: prompt.lines.join('\n') || 'Space access has changed.',
      confirmLabel: 'Start session',
      focusCancel: true,
      onConfirm: () => retry(prompt.confirm),
      onCancel: () => {
        restoreStart.current = true;
        dispatch({ type: 'startCancelled' });
      },
    });
  };

  const start = async (
    confirm: PlacementConfirm = { guests: [], rules: [] },
    preparedProject?: { id: string | null },
  ) => {
    if (startingRef.current || block) return;
    startingRef.current = true;
    dispatch({ type: 'start' });
    let started = false;
    try {
      if (osOpen && existingSessionId) {
        const reply = await requestHost(
          (requestId) => ({
            type: 'osOpen:existing',
            id: osOpen.id,
            sessionId: existingSessionId,
            window: destination,
            requestId,
          }),
          ['osOpen:existingResult'],
          REPLY_TIMEOUT_MS,
        );
        if (reply?.ok) {
          started = true;
          onStarted(existingSessionId, []);
        } else {
          dispatch({
            type: 'startFailed',
            reason: 'The selected session is unavailable',
            project: false,
          });
        }
        return;
      }
      let projectId = preparedProject ? preparedProject.id : state.projectId;
      if (!preparedProject && state.pendingProjectName !== undefined) {
        const name = state.pendingProjectName;
        const created = await requestHost(
          (requestId) => ({ type: 'project:create', name, requestId }),
          ['project:created', 'project:opResult'],
          REPLY_TIMEOUT_MS,
        );
        if (created?.type !== 'project:created') {
          dispatch({ type: 'startFailed', reason: "couldn't create space", project: true });
          return;
        }
        projectId = created.id;
        // A retry after a failed openRepo reuses this project instead of creating a second one.
        dispatch({ type: 'setProject', projectId });
      }
      if (machineId && remote && machine) {
        const [folder, ...roots] = state.folders;
        let remoteBrief: Extract<AgentOp, { op: 'start' }>['brief'];
        if (briefReq?.kind === 'file') {
          const reply = await requestHost(
            (requestId) => ({
              type: 'brief:probe',
              requestId,
              path: briefReq.path,
              includeText: true,
            }),
            ['brief:probed'],
            REPLY_TIMEOUT_MS,
          );
          if (!reply?.ok || reply.text === undefined) {
            dispatch({
              type: 'remoteStartFailed',
              reason: BRIEF_STR.errors[reply?.error ?? 'brief-unreadable'],
            });
            return;
          }
          remoteBrief = reply.text === null ? { kind: 'none' } : { kind: 'text', text: reply.text };
        } else if (briefReq?.kind === 'text')
          remoteBrief = { kind: 'text', text: briefReq.text.trim() };
        else remoteBrief = briefReq ?? { kind: 'none' };
        const deadline = Date.now() + 5000;
        let reply: RemoteAgentReply;
        do {
          const shared =
            projectId === null
              ? null
              : ctxRef.current.projects.find((project) => project.id === projectId)?.sharedIds?.[0];
          reply =
            shared === undefined
              ? { ok: false, error: 'space_missing', message: '' }
              : await remote.startOn(machineId, {
                  op: 'start',
                  agentId: state.agentId,
                  name: state.name.trim() || null,
                  folder,
                  roots,
                  space: shared,
                  brief: remoteBrief,
                  confirm,
                });
          if (reply.ok || reply.error !== 'space_missing' || Date.now() >= deadline) break;
          await new Promise((resolve) => setTimeout(resolve, 150));
        } while (Date.now() < deadline);
        if (reply.ok && reply.result.op === 'start') {
          started = true;
          remote.onStarted(machineId, reply.result.sessionId, reply.result.droppedRoots);
        } else if (!reply.ok && reply.error === 'needs_confirmation' && reply.confirm) {
          const { guests, guestIds, rules } = reply.confirm;
          showPlacement(
            {
              reason: 'needs_confirmation',
              rules,
              gains: guests.map((name, index) => ({ name, linkId: guestIds[index] })),
            },
            projectId,
            (next) => void start(next, { id: projectId }),
          );
        } else if (!reply.ok) {
          const name = state.name.trim() || label;
          dispatch({
            type: 'remoteStartFailed',
            reason:
              reply.error === 'space_missing'
                ? `That space hasn’t reached ${machine.name} yet. Try again.`
                : reply.error === 'launch_unconfirmed'
                  ? `${name} may have started on ${machine.name}. Check its row.`
                  : reply.message,
            field: reply.error === 'folder_missing' ? 'folder' : undefined,
            unconfirmed: reply.error === 'launch_unconfirmed',
          });
        } else
          dispatch({
            type: 'remoteStartFailed',
            reason: 'The machine returned an unexpected start result.',
          });
        return;
      }
      const [path, ...roots] = state.folders;
      const reply = await requestHost(
        (requestId) => ({
          type: 'openRepo',
          confirm,
          path,
          agentId: state.agentId,
          roots,
          projectId,
          ...(briefReq ? { brief: briefReq } : {}),
          ...(prefill.cardId ? { cardId: prefill.cardId } : {}),
          ...(osOpen ? { osOpen: { id: osOpen.id, window: destination } } : {}),
          requestId,
        }),
        ['openRepo:result'],
        REPLY_TIMEOUT_MS,
      );
      if (reply?.refusal?.reason === 'needs_confirmation') {
        showPlacement(reply.refusal, projectId, (next) => void start(next, { id: projectId }));
        return;
      }
      if (reply?.refusal?.reason === 'links-unavailable') {
        dispatch({ type: 'startFailed', reason: reply.refusal.message, project: false });
        return;
      }
      if (reply?.sessionId) {
        started = true;
        onStarted(reply.sessionId, reply.droppedRoots);
        return;
      }
      const reason = reply?.error ? START_ERROR[reply.error] : 'no reply from host';
      dispatch({ type: 'startFailed', reason, project: false });
    } finally {
      // The unmount lands a render after onStarted; a held Enter in that gap must not re-arm.
      if (!started) startingRef.current = false;
    }
  };

  const presentOsRefusal = useEffectEvent((refusal: ProjectMoveRefusal) => {
    if (refusal.reason === 'links-unavailable') {
      dispatch({ type: 'startFailed', reason: refusal.message, project: false });
      return;
    }
    const projectId = state.projectId;
    dispatch({ type: 'start' });
    showPlacement(refusal, projectId, (next) => void start(next, { id: projectId }));
  });
  useEffect(() => {
    if (osOpen?.placementRefusal) presentOsRefusal(osOpen.placementRefusal);
  }, [osOpen?.placementRefusal]);

  useEffect(() => {
    if (placementDialog || starting || block || !restoreStart.current) return;
    restoreStart.current = false;
    startButton.current?.focus();
  }, [block, placementDialog, starting]);

  const onFrameKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Enter') return;
    const t = e.target as HTMLElement;
    // Enter is Start only from the frame or a pill; every other control owns its own Enter.
    if (t !== e.currentTarget && t.getAttribute('role') !== 'radio') return;
    e.preventDefault();
    void start();
  };

  const dismiss = () => {
    if (!(osOpen || machineId) || !startingRef.current) onClose();
  };

  return (
    <ModalLayer onDismiss={dismiss}>
      <div
        ref={frameRef}
        className="modal ns"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={onFrameKey}
      >
        <div className="ns__head">
          <div className="ns__titles">
            <span id={titleId} className="modal__title modal__title--compact">
              {osOpen ? 'Open in Conduit' : 'New session'}
            </span>
            {osOpen && (
              <span className="modal__sub" title={osOpen.targetPaths.join('\n')}>
                {osOpen.targetPaths.length === 1
                  ? osOpen.targetPaths[0]
                  : `${osOpen.targetPaths.length} files and folders`}
              </span>
            )}
            {prefill.cardTitle && (
              <span className="modal__sub">{`Start a session for "${prefill.cardTitle}"`}</span>
            )}
          </div>
          <span className="ns__esc" aria-hidden>
            Esc
          </span>
        </div>

        <div className="ns__body">
          {osOpen && (
            <>
              <section className="ns__section">
                <span className="ns__label">Open in</span>
                <SelectField
                  ariaLabel="Open in"
                  value={existingSessionId}
                  disabled={starting}
                  options={[
                    { value: '', label: 'New session' },
                    ...osOpen.matching.map((s) => ({
                      value: s.id,
                      label: s.name,
                      detail: s.home,
                    })),
                    ...osOpen.other.map((s, index) => ({
                      value: s.id,
                      label: s.name,
                      detail: s.home,
                      ...(index === 0 ? { group: 'Other sessions' } : {}),
                    })),
                  ]}
                  onChange={(id) => {
                    setExistingSessionId(id);
                    dispatch({ type: 'clearStartError' });
                  }}
                />
              </section>
              <section className="ns__section">
                <span className="ns__label">Window</span>
                <SelectField
                  ariaLabel="Window"
                  value={destination}
                  disabled={starting}
                  options={[
                    { value: 'this', label: 'This window' },
                    { value: 'new', label: 'New window' },
                  ]}
                  onChange={(value) => setDestination(value === 'new' ? 'new' : 'this')}
                />
              </section>
            </>
          )}
          {!existingSessionId && (
            <>
              <section className="ns__section">
                <span className="ns__label">Launch</span>
                {machineId ? (
                  <SelectField
                    ariaLabel="Remote agent"
                    value={state.agentId}
                    disabled={starting}
                    options={[
                      { value: '', label: 'Choose an agent' },
                      ...(machine?.agents ?? []).map((agent) => ({
                        value: agent.id,
                        label: agent.label,
                      })),
                    ]}
                    onChange={(id) => dispatch({ type: 'pickAgent', id, fromMore: false })}
                  />
                ) : (
                  <NewSessionLaunchRow
                    agents={agents}
                    launchers={launchers}
                    ranking={ranking}
                    selectedId={state.agentId}
                    extraPillId={state.extraPillId}
                    onPick={(id, fromMore) => dispatch({ type: 'pickAgent', id, fromMore })}
                    customCount={launchers.filter((l) => l.kind === 'custom').length}
                  />
                )}
              </section>

              <section className="ns__section ns__placement">
                <NewSessionProjectChip
                  projects={[...ctx.projects]}
                  projectId={state.projectId}
                  pendingName={state.pendingProjectName}
                  error={state.projectError}
                  onSet={(projectId) => dispatch({ type: 'setProject', projectId })}
                  onNew={(name) => dispatch({ type: 'newProject', name })}
                />
                {remote && !osOpen && (
                  <NewSessionMachine
                    machines={remote.machines}
                    selected={machineId}
                    disabled={starting}
                    onChange={(next) => {
                      keepBrief.current = true;
                      probed.current.clear();
                      setProbeUnavailable(false);
                      dispatch({ type: 'setMachine', machineId: next });
                    }}
                  />
                )}
              </section>
              {machineId && (
                <label className="ns__section ns-remote-name">
                  <span className="ns__label">Name</span>
                  <input
                    value={state.name}
                    disabled={starting}
                    placeholder="Optional"
                    onChange={(event) => dispatch({ type: 'setName', name: event.target.value })}
                  />
                </label>
              )}

              <section className="ns__section">
                <span className="ns__label">Folders</span>
                <NewSessionFolders
                  key={machineId ?? 'local'}
                  listRemote={machineId ? listRemote : undefined}
                  error={state.folderError}
                  folders={state.folders}
                  probes={state.probes}
                  repos={machineId ? [] : [...ctx.repos]}
                  flashKey={state.flashKey}
                  hint={state.hint}
                  atCap={state.folders.length >= MAX_DIALOG_FOLDERS}
                  onAdd={(path) => dispatch({ type: 'addFolder', path })}
                  onRemove={(path) => dispatch({ type: 'removeFolder', path })}
                  onMakeHome={(path) => dispatch({ type: 'makeHome', path })}
                />
              </section>

              <NewSessionRoleBrief
                state={brief}
                dispatch={dispatchBrief}
                onBrowse={() => void browseBrief()}
              />

              {!machineId && (
                <section className="ns__section">
                  <span className="ns__label">Launches as</span>
                  <NewSessionPreview
                    view={preview}
                    hasFolders={state.folders.length > 0}
                    label={label}
                  />
                </section>
              )}
            </>
          )}
        </div>

        {(state.startError || (probeUnavailable && !unavailable && !existingSessionId)) && (
          <div className="ns__error" role="alert">
            {state.startError ?? SERVICE_UNAVAILABLE_COPY}
          </div>
        )}
        <div className="modal__foot ns__foot">
          <span id={reasonId} className="ns__reason">
            {block?.reason}
          </span>
          <div className="modal__actions">
            <button
              type="button"
              className="btn"
              onClick={dismiss}
              disabled={Boolean(osOpen || machineId) && starting}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn--primary"
              ref={startButton}
              disabled={block !== null || starting}
              aria-describedby={block ? reasonId : undefined}
              onClick={() => void start()}
            >
              {existingSessionId
                ? 'Open session'
                : machineId && state.startError && !state.launchUnconfirmed
                  ? 'Try again'
                  : 'Start session'}
            </button>
          </div>
        </div>
        <div className="ns__live" aria-live="polite">
          <span>{state.announce}</span>
          <span>{briefAnnouncement(brief)}</span>
        </div>
      </div>
      {placementDialog && (
        <ConfirmDialog state={placementDialog} onClose={() => setPlacementDialog(null)} />
      )}
    </ModalLayer>
  );
}
