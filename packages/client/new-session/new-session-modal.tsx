import { agentIconKindFromText } from '@conduit/workspace/agent-icon';
import { AGENT_CLIS } from '@conduit/workspace/conduit-mcp/install-types';
import { qualify } from '@conduit/workspace/contracts/machine-id';
import { folderKey } from '@conduit/workspace/folder-key';
import type { DroppedRoot } from '@conduit/workspace/folder-validation';
import { preferredShellId, rankLaunchers } from '@conduit/workspace/launchers';
import { MAX_MESSAGE_CHARS } from '@conduit/workspace/message-text';
import {
  type NewSessionPrefill,
  type SeedContext,
  seedNewSession,
} from '@conduit/workspace/new-session-seed';
import type { OsOpenPicker, OsOpenWindow } from '@conduit/workspace/os-open';
import type { PlacementConfirm } from '@conduit/workspace/placement';
import {
  type HostToWebview,
  MAX_PROBE_PATHS,
  type ProjectMoveRefusal,
  type WebviewToHost,
} from '@conduit/workspace/protocol';
import { BRIEF_MAX_BYTES, decodeBrief } from '@conduit/workspace/role-brief';
import { sessionNameFromPath } from '@conduit/workspace/session-name';
import type { BriefRequest } from '@conduit/workspace/types';
import {
  type KeyboardEvent,
  useContext,
  useEffect,
  useEffectEvent,
  useId,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'react';
import { ProgramMark } from '../agent-marks/live-mark';
import { isDesktop, isHosted, personAsks, post } from '../bridge';
import { ConfirmDialog, type ConfirmState } from '../components/confirm-dialog';
import { ModalLayer } from '../components/modal-layer';
import { SelectField } from '../components/select-field';
import { SpaceViewers } from '../components/space-viewers';
import { FolderBrowser } from '../folder-browser/folder-browser';
import { FOLDER_STR } from '../folder-browser/folder-browser-strings';
import {
  agentOn,
  firstAgentOn,
  type MachineAgent,
  programOf,
  useHiddenFolders,
  useMachineActivity,
  useMachineChoices,
} from '../folder-browser/machine-choices';
import { foldersOn } from '../host/folders';
import { requestHost, requestHostUntilAbort } from '../host-request';
import { useMachineFacts } from '../machines/machine-facts';
import { NavigationContext } from '../shell/seams';
import { SERVICE_UNAVAILABLE_COPY } from '../shell/server-unavailable';
import './new-session.css';
import { IconWorking } from '../loading/loading';
import { useCloudSpaces } from './cloud-spaces';
import { CustomCommandForm, NewSessionAgent } from './new-session-agent';
import { NewSessionBriefButton } from './new-session-brief-button';
import { type FolderPicking, NewSessionFolders } from './new-session-folders';
import {
  machineRows,
  NewSessionMachine,
  readyPrograms,
  useFreestPick,
} from './new-session-machine';
import { NewSessionPreview } from './new-session-preview';
import { NewSessionRoleBrief } from './new-session-role-brief';
import { NewSessionSpace } from './new-session-space';
import {
  initialNewSessionState,
  type LaunchPreviewView,
  MAX_DIALOG_FOLDERS,
  type NewSessionAction,
  type NewSessionState,
  reduceNewSession,
  startBlock,
} from './new-session-state';
import { cliName, DIALOG_STR } from './new-session-strings';
import { placementPrompt } from './placement-confirm';
import {
  type BriefFile,
  briefAnnouncement,
  briefRequestOf,
  briefStartBlock,
  initialBriefState,
  reduceBrief,
} from './role-brief-state';
import { BRIEF_STR } from './role-brief-strings';
import { useAgentNames } from './use-agent-names';

const REPLY_TIMEOUT_MS = 5000;
/** Another machine may first have to wake its engine, and this one may still be loading its mailbox. */
const START_MS = 30_000;
/** Between asking again, and until it stops asking by itself. */
const ASK_AGAIN_MS = 3000;
const ASK_FOR_MS = 120_000;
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
  'message-invalid': 'first message is too long',
  'messaging-off': 'this agent can’t receive a first message',
  'unknown-space': 'the space is no longer available',
  'session-ended': 'the agent it opened was closed since',
  'start-changed': 'something was changed since the first try',
  'access-ended': 'you can’t start agents there',
  'start-failed': 'the agent couldn’t be started',
  ...BRIEF_STR.errors,
};

type OpenRepoReply = Extract<HostToWebview, { type: 'openRepo:result' }>;
type OpenRepoRequest = Extract<WebviewToHost, { type: 'openRepo' }>;
/**
 * Anything that doesn't say for sure that nothing opened leaves it open whether something did. An
 * unavailable service proves it only on this computer, which then sent nothing, and only for that
 * one request: `sent` is set once an earlier one may have arrived.
 */
const mayHaveOpened = (
  reply: OpenRepoReply | null,
  machine: string | null,
  sent: boolean,
): boolean =>
  !reply ||
  reply.checking === true ||
  ((machine !== null || sent) && reply.error === 'server-unavailable') ||
  !(reply.sessionId || reply.refusal || reply.error);

async function createLocalSpace(name: string): Promise<string | null> {
  const reply = await requestHost(
    (requestId) => ({ type: 'project:create', name, requestId }),
    ['project:created', 'project:opResult'],
    REPLY_TIMEOUT_MS,
  );
  return reply?.type === 'project:created' ? reply.id : null;
}

export interface NewSessionModalProps {
  prefill: NewSessionPrefill;
  ctx: SeedContext;
  osOpen?: OsOpenPicker;
  serverConnected?: boolean;
  onClose: () => void;
  onStarted: (sessionId: string, dropped: DroppedRoot[]) => void;
}

export function NewSessionModal({
  prefill,
  ctx: local,
  osOpen,
  serverConnected = true,
  onClose,
  onStarted,
}: NewSessionModalProps) {
  const cloud = useCloudSpaces();
  const ctxRef = useRef(local);
  const [state, dispatch] = useReducer(
    (s: NewSessionState, a: NewSessionAction) => reduceNewSession(s, a, ctxRef.current),
    undefined,
    () => {
      const seed = seedNewSession(prefill, local);
      const project = local.projects.find(({ id }) => id === seed.projectId);
      if (!cloud) return initialNewSessionState(seed, project?.name);
      const space = prefill.space ?? cloud.copyOf(project);
      const name = cloud.on(null).find(({ id }) => id === space)?.name;
      return initialNewSessionState({ ...seed, projectId: space }, name);
    },
  );
  const machineId = state.machineId;
  const ctx = useMemo(
    () => (cloud ? { ...local, projects: cloud.on(machineId) } : local),
    [local, cloud, machineId],
  );
  ctxRef.current = ctx;
  const machines = useMachineChoices();
  const machine = machines.find((candidate) => candidate.id === machineId);
  const [customCommandMachine, setCustomCommandMachine] = useState<string | null>(null);
  const navigation = useContext(NavigationContext);
  const [showHidden, setShowHidden] = useHiddenFolders();
  // A signed-in browser runs on no computer of Conduit's; without a network it is the preview's fake shell.
  const here = isDesktop || (!isHosted && machines.length === 0);
  const folderCalls = useMemo(() => (machineId ? foldersOn(machineId) : null), [machineId]);
  /** The agent is open but its first message isn't with it, so the text stays here to copy. */
  const [undelivered, setUndelivered] = useState<{ id: string; dropped: DroppedRoot[] } | null>(
    null,
  );
  const [browsing, setBrowsing] = useState<FolderPicking | null>(null);
  const browsed = useRef(false);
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
  // A new terminal takes only a free focus, and Enter on the button that opened this opens it again.
  const startedRef = useRef(false);
  /** The start whose outcome isn't known. The same form asks about that one; a changed one starts anew. */
  const unknownLaunch = useRef<{
    id: string;
    form: string;
    request: Omit<OpenRepoRequest, 'type' | 'launchId' | 'requestId'>;
  } | null>(null);
  const shown = useRef(false);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  const startButton = useRef<HTMLButtonElement>(null);
  const restoreStart = useRef(false);
  const [placementDialog, setPlacementDialog] = useState<ConfirmState | null>(null);
  const [existingSessionId, setExistingSessionId] = useState(osOpen?.selectedSessionId ?? '');
  const [destination, setDestination] = useState<OsOpenWindow>(osOpen?.window ?? 'this');

  /** The same choice under the Cloud's id, which isn't the person changing the form. */
  const renamedSpace = useRef<{ from: string; to: string } | null>(null);
  const revalidate = useEffectEvent(() => {
    const copy = cloud?.copyOf(local.projects.find(({ id }) => id === state.projectId));
    if (copy && state.projectId) {
      renamedSpace.current = { from: state.projectId, to: copy };
      dispatch({ type: 'setProject', projectId: copy });
    }
    dispatch({ type: 'revalidate' });
  });
  // Ids only: the seed is never recomputed mid-edit (spec §4 "State updates mid-edit").
  // biome-ignore lint/correctness/useExhaustiveDependencies: each new ctx is the trigger.
  useEffect(() => revalidate(), [ctx, machineId]);

  useEffect(() => {
    post({ type: 'launchers:rescan' });
    frameRef.current?.focus();
  }, []);

  const offerLast = useEffectEvent((last: string) => {
    if (state.folders.length === 0) dispatch({ type: 'chooseFolder', path: last });
  });
  // Opening this for a machine, or picking another, is the person asking it. Before the first read of it.
  useEffect(() => {
    if (machineId) personAsks(machineId);
  }, [machineId]);
  useEffect(() => {
    if (!folderCalls) return;
    let current = true;
    void folderCalls.recent().then((reply) => {
      // Only a suggestion: without it the folder stays empty and Browse says what is wrong.
      if (current && reply.ok && reply.value.last !== null) offerLast(reply.value.last);
    });
    return () => {
      current = false;
    };
  }, [folderCalls]);

  useEffect(() => {
    if (browsing) {
      browsed.current = true;
      return;
    }
    if (!browsed.current) return;
    browsed.current = false;
    const frame = frameRef.current;
    (
      frame?.querySelector<HTMLElement>('.ns-folders__browse') ??
      frame?.querySelector<HTMLElement>('.ns-folders__add')
    )?.focus();
  }, [browsing]);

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

  const readBrief = async (file: File) => {
    const seq = ++probeSeq.current;
    // Looked at before reading: a wrong pick can be a film.
    const read: BriefFile =
      file.size > BRIEF_MAX_BYTES
        ? { ok: false, error: 'brief-too-large' }
        : await file.arrayBuffer().then(
            (bytes) => decodeBrief(new Uint8Array(bytes)),
            () => ({ ok: false, error: 'brief-unreadable' }),
          );
    if (seq === probeSeq.current) dispatchBrief({ type: 'fileRead', file: read });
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
  const { nameOf: agentName, add: addRemoteCommand } = useAgentNames(
    machine?.mine ? machine.id : null,
  );
  const [addedCommands, setAddedCommands] = useState<{ machine: string; id: string }[]>([]);
  const remotePicker = useRef<HTMLDivElement>(null);
  // A successful add is usable before the heartbeat. Once published, directory readiness takes over.
  const waitingCommands = addedCommands.filter(
    ({ machine: id, id: cli }) =>
      !machines.find((one) => one.id === id)?.agents.some((agent) => agent.cli === cli),
  );
  if (waitingCommands.length !== addedCommands.length) setAddedCommands(waitingCommands);
  /** With the commands added here that the machine hasn't published yet. */
  const offering = machines.map((one) => ({
    ...one,
    agents: [
      ...one.agents,
      ...waitingCommands.flatMap(({ machine: id, id: cli }): MachineAgent[] =>
        one.mine && one.id === id
          ? [{ cli, state: 'ready', firstMessage: false, version: null }]
          : [],
      ),
    ],
  }));
  const remoteAgents = offering.find((one) => one.id === machineId)?.agents ?? [];
  const activity = useMachineActivity();
  const facts = useMachineFacts(!osOpen && !existingSessionId && machines.length > 0);
  const [freest, setFreest] = useState(!here && !osOpen && state.machineId === null);
  /** Until the person names a program, one that no machine has may be replaced. */
  const programPicked = useRef(false);
  const thisComputer = here
    ? { agents: local.agents, reported: activity.agents, factsId: activity.here }
    : null;
  const programName = (program: string) =>
    AGENT_CLIS.some((cli) => cli === program)
      ? cliName(program)
      : (local.agents.find((agent) => programOf(agent.id) === program)?.label ??
        agentName(program));
  const rowsFor = (program: string) =>
    machineRows({
      machines: offering,
      here: thisComputer,
      program,
      programName: programName(program),
      facts,
      running: activity.running,
    });
  let program = programOf(state.agentId);
  if (
    freest &&
    !here &&
    machineId === null &&
    !programPicked.current &&
    !rowsFor(program).some((row) => row.eligible)
  )
    program = programOf(firstAgentOn(offering.find((one) => !one.unavailable)));
  const machineChoiceRows = rowsFor(program);

  const setMachine = (next: string | null) => {
    setCustomCommandMachine(null);
    keepBrief.current = true;
    probed.current.clear();
    setProbeUnavailable(false);
    const agentId =
      next === null
        ? (local.agents.find((agent) => programOf(agent.id) === program)?.id ?? state.agentId)
        : agentOn(
            offering.find((one) => one.id === next),
            program,
          );
    dispatch({ type: 'setMachine', machineId: next, agentId });
  };
  const freestPick = useFreestPick({
    freest,
    program,
    rows: machineChoiceRows,
    starting: state.phase === 'starting',
    unconfirmed: state.launchUnconfirmed !== undefined,
    onPick: setMachine,
  });
  const leaveFreest = () => {
    setFreest(false);
    freestPick.reset();
  };
  const chooseFreest = () => {
    setFreest(true);
    freestPick.reset();
  };
  const spellProgram = useEffectEvent(() => {
    // Opened for a machine: what it can run, and how it names it, is known only once the machines are.
    if (machineId === null || !machine) return;
    const agentId = state.agentId ? agentOn(machine, state.agentId) : firstAgentOn(machine);
    if (agentId !== state.agentId) dispatch({ type: 'setMachine', machineId, agentId });
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: machines arrive after the dialog can open.
  useEffect(() => spellProgram(), [machines, machineId]);

  const installedHere = machineId
    ? remoteAgents.filter((agent) => agent.state !== 'not_installed').map((agent) => agent.cli)
    : local.agents.map((agent) => agent.id);
  // Reaching one changes the machine, which a file opened from the system can't choose.
  const elsewhere = osOpen
    ? []
    : readyPrograms(offering, thisComputer).filter(
        (cli) => !installedHere.some((id) => programOf(id) === cli),
      );
  const pickProgram = (id: string) => {
    programPicked.current = true;
    dispatch({ type: 'pickAgent', id, fromMore: false });
  };
  const pickElsewhere = (id: string) => {
    pickProgram(id);
    setFreest(true);
  };
  /** A browser has no programs of its own, also before Freest has picked. */
  const machinePrograms = machineId !== null || (!here && elsewhere.length > 0);
  const ownAgents = remoteAgents.filter(
    (agent) => !elsewhere.some((cli) => cli === programOf(agent.cli)),
  );

  const remoteAgent = remoteAgents.find((agent) => agent.cli === state.agentId);
  const missing = remoteAgent && remoteAgent.state !== 'ready' ? remoteAgent.state : null;
  // An empty reason: the dialog already says it beside the field or above the buttons.
  const remoteBlock = () => {
    if (missing) return { reason: '' };
    if (!machine) return { reason: DIALOG_STR.machineGone };
    if (!machine.online) return { reason: DIALOG_STR.offline(machine.name) };
    if (machine.unavailable) return { reason: DIALOG_STR.remoteOff(machine.name) };
    if (!remoteAgent) return { reason: 'Choose an agent' };
    if (state.folders.length === 0) return { reason: 'Add a folder to start' };
    return briefStartBlock(brief, undefined);
  };
  const unavailable = osOpen && (!serverConnected || agents.length === 0);
  const block = unavailable
    ? { reason: 'No terminals available' }
    : existingSessionId
      ? null
      : state.projectMissing || freestPick.pending
        ? { reason: '' }
        : machineId
          ? remoteBlock()
          : (startBlock(state, preview, agents) ??
            briefStartBlock(brief, preview.result?.briefBlocked));
  const label = machineId
    ? agentName(state.agentId)
    : (agents.find((a) => a.id === state.agentId)?.label ?? state.agentId);
  const takesMessage = remoteAgent?.firstMessage ?? true;
  const starting = state.phase === 'starting';
  const viewers = cloud?.viewers(state.projectId) ?? [];
  const spaceName = ctx.projects.find(({ id }) => id === state.projectId)?.name ?? '';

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
      message: prompt.message,
      viewers: prompt.viewers,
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
    // Whoever is named at the space field was agreed to by pressing Start.
    confirm: PlacementConfirm = { guests: viewers.map(({ id }) => id), rules: [] },
    prepared?: { id: string | null; launchId: string },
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
          startedRef.current = true;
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
      let projectId = prepared ? prepared.id : state.projectId;
      if (!prepared && state.pendingProjectName !== undefined) {
        const name = state.pendingProjectName;
        const created = cloud ? await cloud.create(name) : await createLocalSpace(name);
        if (created === null) {
          dispatch({ type: 'startFailed', reason: "couldn't create space", project: true });
          return;
        }
        projectId = created;
        // A retry after a failed openRepo reuses this project instead of creating a second one.
        dispatch({ type: 'setProject', projectId, created: name });
      }
      let sentBrief: BriefRequest | undefined = briefReq;
      if (machineId && briefReq?.kind === 'file') {
        // The file is on this computer, so its text travels instead of its path.
        const file = await requestHost(
          (requestId) => ({
            type: 'brief:probe',
            requestId,
            path: briefReq.path,
            includeText: true,
          }),
          ['brief:probed'],
          REPLY_TIMEOUT_MS,
        );
        if (!file?.ok || file.text === undefined) {
          const reason = BRIEF_STR.errors[file?.error ?? 'brief-unreadable'];
          dispatch({ type: 'startFailed', reason, project: false });
          return;
        }
        sentBrief = file.text === null ? { kind: 'none' } : { kind: 'text', text: file.text };
      }
      const [path, ...roots] = state.folders.map((folder) => qualify(machineId, folder));
      const firstMessage = takesMessage ? state.firstMessage.trim() : '';
      const asked = {
        path,
        agentId: state.agentId,
        roots,
        ...(sentBrief ? { brief: sentBrief } : {}),
        ...(firstMessage ? { firstMessage } : {}),
        ...(osOpen ? { osOpen: { id: osOpen.id, window: destination } } : {}),
      };
      const place = cloud && projectId !== null ? { space: projectId } : { projectId };
      const renamed = renamedSpace.current;
      const chosen = renamed?.to === projectId ? renamed.from : projectId;
      const form = JSON.stringify([asked, chosen]);
      const unsure = unknownLaunch.current;
      // The engine knows a repeat by its id and its content, so it goes out exactly as it first did.
      const launch =
        unsure?.form === form
          ? unsure
          : {
              id: prepared?.launchId ?? crypto.randomUUID(),
              form,
              request: { confirm, ...asked, ...place },
            };
      const launchId = launch.id;
      const ask = () =>
        requestHost(
          (requestId) => ({ type: 'openRepo', ...launch.request, launchId, requestId }),
          ['openRepo:result'],
          START_MS,
        );
      const stopAt = Date.now() + ASK_FOR_MS;
      let reply = await ask();
      while (mayHaveOpened(reply, machineId, unknownLaunch.current === launch)) {
        unknownLaunch.current = launch;
        const asking = Date.now() < stopAt;
        const reason = DIALOG_STR.mayHaveStarted(label, machine?.name);
        if (shown.current) dispatch({ type: 'startUnconfirmed', reason, asking });
        if (!asking) return;
        await new Promise((resolve) => setTimeout(resolve, ASK_AGAIN_MS));
        if (!shown.current) return;
        reply = await ask();
      }
      if (!shown.current || !reply) return;
      unknownLaunch.current = null;
      if (reply?.refusal?.reason === 'needs_confirmation') {
        showPlacement(
          reply.refusal,
          projectId,
          (next) => void start(next, { id: projectId, launchId }),
        );
        return;
      }
      if (reply?.refusal?.reason === 'links-unavailable') {
        dispatch({ type: 'startFailed', reason: reply.refusal.message, project: false });
        return;
      }
      if (reply?.sessionId) {
        started = true;
        startedRef.current = true;
        if (reply.messageError)
          setUndelivered({ id: reply.sessionId, dropped: reply.droppedRoots });
        else onStarted(reply.sessionId, reply.droppedRoots);
        return;
      }
      if (machineId && machine) {
        const folder = sessionNameFromPath(state.folders[0]);
        if (reply.error === 'home-missing' || reply.error === 'invalid-path')
          dispatch({
            type: 'remoteStartFailed',
            reason: FOLDER_STR.failure[
              reply.error === 'home-missing' ? 'not-found' : 'not-a-folder'
            ]('', folder),
            field: 'folder',
          });
        else
          dispatch({
            type: 'remoteStartFailed',
            reason:
              reply.error === undefined
                ? DIALOG_STR.offline(machine.name)
                : START_ERROR[reply.error],
          });
        return;
      }
      const reason = reply.error
        ? (reply.message ?? START_ERROR[reply.error])
        : 'the reply was empty';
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
    showPlacement(
      refusal,
      projectId,
      (next) => void start(next, { id: projectId, launchId: crypto.randomUUID() }),
    );
  });
  useEffect(() => {
    if (osOpen?.placementRefusal) presentOsRefusal(osOpen.placementRefusal);
  }, [osOpen?.placementRefusal]);

  const presentOsFailure = useEffectEvent((failure: NonNullable<OsOpenPicker['startFailure']>) => {
    const reason = failure.checking
      ? DIALOG_STR.mayHaveStarted(label, undefined)
      : (failure.message ?? START_ERROR[failure.error ?? 'start-failed']);
    dispatch({ type: 'startFailed', reason, project: false });
  });
  useEffect(() => {
    if (osOpen?.startFailure) presentOsFailure(osOpen.startFailure);
  }, [osOpen?.startFailure]);

  useEffect(() => {
    if (placementDialog || starting || block || !restoreStart.current) return;
    restoreStart.current = false;
    startButton.current?.focus();
  }, [block, placementDialog, starting]);

  const onFrameKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Enter') return;
    // Enter is Start only from the frame; every other control owns its own Enter.
    if (e.target !== e.currentTarget) return;
    e.preventDefault();
    void start();
  };

  /** Leaving sooner would hide whether it started. */
  const mustWait = Boolean(osOpen || machineId) && starting && !state.launchUnconfirmed;
  const dismiss = () => {
    if (!mustWait) onClose();
  };

  if (browsing && folderCalls)
    return (
      <ModalLayer
        pops
        surface={{ id: 'new-agent', shows: 'folders' }}
        onDismiss={() => setBrowsing(null)}
      >
        <div
          className="modal fb-dialog"
          role="dialog"
          aria-modal="true"
          aria-label={FOLDER_STR.title}
        >
          <FolderBrowser
            key={machineId}
            calls={folderCalls}
            machine={
              machine ?? {
                id: machineId ?? '',
                name: DIALOG_STR.machine,
                form: 'full',
                online: false,
              }
            }
            hidden={showHidden}
            onHiddenChange={setShowHidden}
            onChoose={(path) => {
              dispatch({ type: browsing === 'add' ? 'addFolder' : 'chooseFolder', path });
              setBrowsing(null);
            }}
            onBack={() => setBrowsing(null)}
          />
        </div>
      </ModalLayer>
    );

  if (undelivered) {
    const leave = () => onStarted(undelivered.id, undelivered.dropped);
    return (
      <ModalLayer
        pops
        surface={{ id: 'new-agent', shows: 'message' }}
        handedOn={startedRef}
        onDismiss={leave}
      >
        <div className="modal ns" role="dialog" aria-modal="true" aria-labelledby={titleId}>
          <div className="ns__head">
            <span id={titleId} className="modal__title">
              {DIALOG_STR.firstMessage}
            </span>
          </div>
          <div className="ns__body">
            <textarea
              className="ns-input ns-first-message"
              aria-label={DIALOG_STR.firstMessage}
              rows={6}
              readOnly
              value={state.firstMessage}
            />
          </div>
          <div className="ns__error" role="alert">
            {DIALOG_STR.messageLost(label)}
          </div>
          <div className="modal__foot">
            <span />
            <div className="modal__actions">
              <button
                type="button"
                className="btn"
                onClick={() => void navigator.clipboard.writeText(state.firstMessage)}
              >
                {DIALOG_STR.copy}
              </button>
              <button type="button" className="btn btn--primary" autoFocus onClick={leave}>
                {DIALOG_STR.open}
              </button>
            </div>
          </div>
        </div>
      </ModalLayer>
    );
  }

  const agentMark = (cli: string) => (
    <ProgramMark
      icon={{ type: 'kind', kind: agentIconKindFromText(cli) ?? 'terminal' }}
      size={18}
    />
  );
  const notReady = (agent: MachineAgent) =>
    agent.state === 'not_installed' ? DIALOG_STR.notInstalled : DIALOG_STR.notSignedIn;

  return (
    <ModalLayer
      pops
      surface={{ id: 'new-agent', shows: 'agent' }}
      handedOn={startedRef}
      onDismiss={dismiss}
    >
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
          <span id={titleId} className="modal__title">
            {osOpen ? DIALOG_STR.osTitle : DIALOG_STR.title}
          </span>
          {osOpen && (
            <span className="modal__sub" title={osOpen.targetPaths.join('\n')}>
              {osOpen.targetPaths.length === 1
                ? osOpen.targetPaths[0]
                : `${osOpen.targetPaths.length} files and folders`}
            </span>
          )}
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
                <div className="ns__labelrow">
                  <span className="ns__label">{DIALOG_STR.agent}</span>
                  <NewSessionBriefButton
                    changed={brief.supported && brief.mode !== (brief.agentHas ? 'agent' : 'none')}
                  >
                    <NewSessionRoleBrief
                      state={brief}
                      dispatch={dispatchBrief}
                      onBrowse={() => void browseBrief()}
                      onFile={isDesktop ? undefined : (file) => void readBrief(file)}
                    />
                    {!machineId && (
                      <section className="ns__section">
                        <span className="ns__label">{DIALOG_STR.launchesAs}</span>
                        <NewSessionPreview
                          view={preview}
                          hasFolders={state.folders.length > 0}
                          label={label}
                        />
                      </section>
                    )}
                  </NewSessionBriefButton>
                </div>
                {machinePrograms ? (
                  <div ref={remotePicker} className="ns-remote-picker">
                    <SelectField
                      ariaLabel={DIALOG_STR.agent}
                      value={state.agentId || program}
                      disabled={starting}
                      options={[
                        ...ownAgents.map((agent) => ({
                          value: agent.cli,
                          label: agentName(agent.cli),
                          mark: agentMark(agent.cli),
                          detail: agent.state === 'ready' ? undefined : notReady(agent),
                        })),
                        ...elsewhere.map((cli) => ({
                          value: cli,
                          label: agentName(cli),
                          mark: agentMark(cli),
                        })),
                      ]}
                      onChange={(id) =>
                        elsewhere.some((cli) => cli === id) ? pickElsewhere(id) : pickProgram(id)
                      }
                      action={
                        machine?.mine
                          ? {
                              label: 'Custom command…',
                              disabled: !!machine.unavailable,
                              run: () => setCustomCommandMachine(machine.id),
                            }
                          : undefined
                      }
                    />
                    {machine?.mine && customCommandMachine === machine.id && (
                      <CustomCommandForm
                        key={machine.id}
                        create={addRemoteCommand}
                        onDone={(id) => {
                          if (id) {
                            setAddedCommands((current) => [
                              ...current,
                              { machine: machine.id, id },
                            ]);
                            // The command is on this machine only.
                            leaveFreest();
                            pickProgram(id);
                          }
                          setCustomCommandMachine(null);
                          remotePicker.current?.querySelector('button')?.focus();
                        }}
                      />
                    )}
                  </div>
                ) : (
                  <NewSessionAgent
                    agents={agents}
                    launchers={launchers}
                    ranking={ranking}
                    selectedId={state.agentId}
                    onPick={pickProgram}
                    elsewhere={elsewhere}
                    onPickElsewhere={pickElsewhere}
                    customCount={launchers.filter((l) => l.kind === 'custom').length}
                  />
                )}
                {brief.preview === 'failed' && (
                  <div className="ns__problem" role="alert">
                    {BRIEF_STR.previewFailed}
                  </div>
                )}
                {missing && machine && (
                  <div className="ns__problem" role="alert">
                    <span>{DIALOG_STR.missing[missing](label, machine.name)}</span>
                    {navigation && (
                      <button
                        type="button"
                        className="btn btn--sm"
                        onClick={() => {
                          onClose();
                          navigation.go({
                            view: 'dashboard',
                            section: 'machines',
                            machine: machine.id,
                          });
                        }}
                      >
                        {missing === 'not_installed' ? DIALOG_STR.install : DIALOG_STR.signIn}
                      </button>
                    )}
                  </div>
                )}
              </section>
              {!osOpen && (
                <NewSessionMachine
                  rows={machineChoiceRows}
                  selected={machineId}
                  freest={freest}
                  pick={freestPick.name}
                  disabled={starting}
                  onChange={(next) => {
                    leaveFreest();
                    setMachine(next);
                  }}
                  onFreest={chooseFreest}
                />
              )}
              <section className="ns__section">
                <NewSessionFolders
                  key={machineId ?? 'local'}
                  onBrowseMachine={machineId ? setBrowsing : undefined}
                  error={state.folderError}
                  folders={state.folders}
                  probes={state.probes}
                  repos={machineId ? [] : [...ctx.repos]}
                  flashKey={state.flashKey}
                  hint={state.hint}
                  atCap={state.folders.length >= MAX_DIALOG_FOLDERS}
                  onAdd={(path) => dispatch({ type: 'addFolder', path })}
                  onReplace={(path) => dispatch({ type: 'chooseFolder', path })}
                  onRemove={(path) => dispatch({ type: 'removeFolder', path })}
                  onMakeHome={(path) => dispatch({ type: 'makeHome', path })}
                />
              </section>
              {takesMessage && (
                <section className="ns__section">
                  <span className="ns__label">{DIALOG_STR.firstMessage}</span>
                  <textarea
                    className="ns-input ns-first-message"
                    aria-label={DIALOG_STR.firstMessage}
                    rows={3}
                    maxLength={MAX_MESSAGE_CHARS}
                    value={state.firstMessage}
                    onChange={(e) => dispatch({ type: 'setFirstMessage', text: e.target.value })}
                  />
                </section>
              )}
              <section className="ns__section">
                <span className="ns__label">{DIALOG_STR.space}</span>
                <NewSessionSpace
                  projects={[...ctx.projects]}
                  projectId={state.projectId}
                  pendingName={state.pendingProjectName}
                  chosenName={state.projectName}
                  error={
                    state.projectError
                      ? DIALOG_STR.spaceFailed
                      : state.projectMissing
                        ? DIALOG_STR.spaceMissing
                        : undefined
                  }
                  onSet={(projectId) => dispatch({ type: 'setProject', projectId })}
                  onNew={(name) => dispatch({ type: 'newProject', name })}
                />
                {viewers.length > 0 && <SpaceViewers space={spaceName} people={viewers} />}
              </section>
            </>
          )}
        </div>

        {(state.launchUnconfirmed ||
          state.startError ||
          (probeUnavailable && !unavailable && !existingSessionId)) && (
          <div className="ns__error" role="alert">
            {state.launchUnconfirmed ?? state.startError ?? SERVICE_UNAVAILABLE_COPY}
            {state.launchUnconfirmed && !machineId && cloud && navigation && (
              <button
                type="button"
                className="btn btn--sm"
                onClick={() => {
                  onClose();
                  navigation.go({ view: 'dashboard', section: 'agents' });
                }}
              >
                {DIALOG_STR.agents}
              </button>
            )}
          </div>
        )}
        <div className="modal__foot ns__foot">
          <span id={reasonId} className="ns__reason">
            {block?.reason}
          </span>
          <div className="modal__actions">
            <button type="button" className="btn" onClick={dismiss} disabled={mustWait}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn--primary"
              ref={startButton}
              disabled={block !== null || starting}
              aria-busy={starting || undefined}
              aria-describedby={block ? reasonId : undefined}
              onClick={() => void start()}
            >
              {starting && <IconWorking size={14} />}
              {existingSessionId ? DIALOG_STR.open : DIALOG_STR.start}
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
