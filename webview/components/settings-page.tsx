import {
  Fragment,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import type { AgentCli } from '../../src/conduit-mcp/install-types';
import type { LibraryCollection } from '../../src/contracts/library';
import type { ConfigOp, ConfigResult, RemoteSettings } from '../../src/contracts/machine-config';
import type { AutoResumeMode } from '../../src/contracts/scheduler';
import type { ServerSettings } from '../../src/contracts/server-protocol';
import type { LogLevel } from '../../src/logging';
import type { FileManagerStatus } from '../../src/os-integration/status';
import type { AboutInfo } from '../../src/protocol';
import type {
  AppSettings,
  AutoSaveMode,
  Background,
  BgIntensity,
  ChangesViewMode,
  Density,
  FontSize,
  HtmlDefaultView,
  IconPack,
} from '../../src/settings';
import { AUTO_SAVE_MODES, DEFAULT_SETTINGS, THEME_DEFAULTS } from '../../src/settings';
import type { SkillDestination, SkillInfo, SkillStatus } from '../../src/skills';
import type { AgentDefinition, Session } from '../../src/types';
import { APPEARANCE_SECTIONS, type AppearanceControlId } from '../appearance-sections';
import { AUTO_SAVE_COPY } from '../auto-save-copy';
import {
  copyDiagnostics,
  fileManagerIntegration,
  installSkill,
  listSkills,
  openExternal,
  readLogTail,
  revealLogs,
  subscribe,
} from '../bridge';
import { CHROME_STR } from '../chrome-strings';
import { AGENT_SETUP_STR, MCP_STR, type McpTabId } from '../conduit-mcp-strings';
import { visibleLink } from '../guest-links-view-model';
import { requestHost } from '../host-request';
import { IconCheck, IconChevron, IconDownload, IconRefreshCw } from '../icons';
import { LibraryNavigation } from '../library-browser';
import { LIBRARY_STR } from '../library-strings';
import { machineSpaceName } from '../machine-mcp-api';
import { connectMachine } from '../machines-store';
import { useNetworkState } from '../network-store';
import { useSettings } from '../settings';
import {
  type SettingsTarget,
  SettingsTargetProvider,
  useSettingsTarget,
  useSettingsTargetDetail,
} from '../settings-target';
import { DEFAULT_CUSTOM, validateShader } from '../shader-source';
import { MONO_FONTS, THEMES, type ThemeDef, UI_FONTS } from '../themes';
import { useAgentSetup } from '../use-agent-setup';
import { useConduitMcp } from '../use-conduit-mcp';
import { useMcpInstall } from '../use-mcp-install';
import { useOverlayEntry } from '../use-overlay-entry';
import { AgentSetupGroup, RemoteAgentSetup } from './agent-setup-group';
import { AutoSaveDelayField } from './auto-save-delay-field';
import { ConfigFileEditor } from './config-file-editor';
import { ConfirmDialog, type ConfirmState } from './confirm-dialog';
import { ConflictLine } from './conflict-line';
import { LibrarySettings, RemoteLibrarySettings } from './library-settings';
import { ConnectionTile, linkStatus } from './links-panel';
import { McpProjectEntries } from './mcp-project-entries';
import { type BackHandler, McpSection } from './mcp-section';
import { OwnMachinePermissions } from './own-machine-permissions';
import type { ActivityScope } from './permissions-activity';
import type { ActivityExceptionSource } from './permissions-activity-why';
import type { AssignmentExceptionSeed } from './permissions-assignments';
import { ReleaseNotesPage } from './release-notes-page';
import { SelectField } from './select-field';
import { AgentRowPreview } from './session-card';
import type { OpenSessionActivity } from './session-permissions-details';
import { SettingsMachinePicker } from './settings-machine-picker';
import { SettingsMachineState } from './settings-machine-state';
import { ShortcutsTab } from './shortcuts-tab';
import { Toggle } from './toggle';
import type { UpdateStatus } from './update-card';

export type SettingsTab =
  | 'general'
  | 'agents'
  | 'limits'
  | 'mcp'
  | 'appearance'
  | 'shortcuts'
  | 'skills'
  | 'links'
  | 'library'
  | 'about';
type Tab = SettingsTab;

const BG_OPTS: { id: Background; label: string }[] = [
  { id: 'none', label: 'None' },
  { id: 'aurora', label: 'Aurora' },
  { id: 'mesh', label: 'Mesh' },
  { id: 'grid', label: 'Grid' },
  { id: 'flow', label: 'Flow' },
  { id: 'shader', label: 'Shader' },
];

const MACHINE_TABS: { id: Tab; label: string }[] = [
  { id: 'mcp', label: MCP_STR.install.tab },
  { id: 'general', label: 'General' },
  { id: 'agents', label: 'Agents and launchers' },
  { id: 'limits', label: 'Usage limits' },
  { id: 'library', label: LIBRARY_STR.title },
];

export function SettingsPage({
  agents,
  initialTab = 'general',
  initialAboutReleaseNotes = false,
  about,
  projectPath = null,
  initialCli,
  initialMcpTab = 'settings',
  initialAgentKey,
  initialLinkId,
  onOpenConnection,
  onOpenSessionActivity,
  onRelaunchPermissionSession,
  navSeq = 0,
  activityScope = {},
  activityMachines = [],
  onAddActivityException,
  onOpenActivity,
  onClose,
  onCheckUpdate,
  onRelaunch,
  updateStatus,
  onSetChangesView,
  serverConnected = true,
  missingServerKeys,
  permissionSessions,
  activityExceptionSeed,
  onActivityExceptionSeedConsumed,
  onOpenRequest,
}: {
  agents: AgentDefinition[];
  initialLinkId?: string;
  onOpenConnection: (id: string) => void;
  onOpenRequest?: (id: string) => void;
  initialTab?: Tab;
  /** Opens About with the release-notes sub-page (What's new, status bar, About button). */
  initialAboutReleaseNotes?: boolean;
  about?: AboutInfo;
  projectPath?: string | null;
  /** Opens the MCP tab at that CLI's row (banner, card menu). */
  initialCli?: AgentCli;
  initialMcpTab?: McpTabId;
  /** An assignment point key; the Agents tab opens that agent. */
  initialAgentKey?: string;
  /** With `initialAgentKey`: a change the row menu staged, opened at Review (E1). */
  /** The session dialog for what the drawer does not show yet (native modes, Codex link). */
  onOpenSessionActivity?: OpenSessionActivity;
  onRelaunchPermissionSession?(sessionId: string, generation: number | null): Promise<void>;
  /** A change re-applies the initial* target without remounting, so staged edits survive. */
  navSeq?: number;
  activityScope?: ActivityScope;
  activityMachines?: readonly { id: string; name: string }[];
  onAddActivityException?: (source: ActivityExceptionSource) => void;
  onOpenActivity?: (scope: ActivityScope) => void;
  onClose: () => void;
  /** The same path as the Changes header toggle, so switching to All unpins (spec D15). */
  onSetChangesView: (view: ChangesViewMode) => void;
  serverConnected?: boolean;
  missingServerKeys?: readonly (keyof ServerSettings)[];
  permissionSessions?: Session[];
  activityExceptionSeed?: AssignmentExceptionSeed | null;
  onActivityExceptionSeedConsumed?: () => void;
  onCheckUpdate?: () => void;
  onRelaunch?: () => void;
  updateStatus?: UpdateStatus | null;
}) {
  const { settings, update } = useSettings();
  const [requestedTab, setTab] = useState<Tab>(initialAboutReleaseNotes ? 'about' : initialTab);
  const network = useNetworkState();
  const machines = (network?.machines ?? []).map((machine) => ({
    machineId: machine.machine_id,
    name: machine.machine,
    state: machine.state,
  }));
  const [pickedId, setPickedId] = useState<string | null>(null);
  const picked = machines.find(({ machineId }) => machineId === pickedId);
  const tab = picked
    ? MACHINE_TABS.some(({ id }) => id === requestedTab)
      ? requestedTab
      : 'general'
    : requestedTab === 'agents' || requestedTab === 'limits'
      ? 'general'
      : requestedTab;
  const dirtyFile = useRef(false);
  const fileEdited = useCallback((dirty: boolean) => {
    dirtyFile.current = dirty;
  }, []);
  const [leaveDialog, setLeaveDialog] = useState<ConfirmState | null>(null);
  const navigate = useCallback((action: () => void) => {
    if (!dirtyFile.current) {
      action();
      return;
    }
    setLeaveDialog({
      title: 'Discard unsaved changes?',
      message: 'Your changes will be lost if you leave.',
      confirmLabel: 'Discard changes',
      focusCancel: true,
      danger: true,
      onConfirm: action,
    });
  }, []);
  function selectMachine(id: string | null) {
    if ((picked?.machineId ?? null) === id) return;
    navigate(() => {
      setPickedId(id);
      setAboutReleaseNotes(false);
      setLibraryOrigin(undefined);
      setTab(tab);
    });
  }
  useEffect(() => {
    if (pickedId !== null && !picked) setPickedId(null);
  }, [pickedId, picked]);

  const agentSetup = useAgentSetup(serverConnected, tab === 'mcp');
  const [aboutReleaseNotes, setAboutReleaseNotes] = useState(initialAboutReleaseNotes);
  const releaseNotesBtnRef = useRef<HTMLButtonElement>(null);
  const pendingReleaseNotesBtnFocusRef = useRef(false);
  useLayoutEffect(() => {
    if (!aboutReleaseNotes && pendingReleaseNotesBtnFocusRef.current) {
      pendingReleaseNotesBtnFocusRef.current = false;
      releaseNotesBtnRef.current?.focus();
    }
  }, [aboutReleaseNotes]);
  const paneRef = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new section starts at its top
  useLayoutEffect(() => {
    if (paneRef.current) paneRef.current.scrollTop = 0;
  }, [tab]);
  // Spent once the row has taken focus, so switching back to the MCP tab doesn't pull it again.
  const [focusCli, setFocusCli] = useState(initialCli);
  const spendFocusCli = useCallback(() => setFocusCli(undefined), []);
  const [mcpTab, setMcpTab] = useState<McpTabId>(initialMcpTab);
  const [agentKey, setAgentKey] = useState(initialAgentKey);
  const spendAgentKey = useCallback(() => {
    setAgentKey(undefined);
  }, []);
  const target = {
    initialTab,
    initialMcpTab,
    initialAgentKey,
    initialCli,
    initialAboutReleaseNotes,
  };
  const targetRef = useRef(target);
  targetRef.current = target;
  const seenNavSeq = useRef(navSeq);
  useEffect(() => {
    if (seenNavSeq.current === navSeq) return;
    seenNavSeq.current = navSeq;
    const next = targetRef.current;
    navigate(() => {
      setPickedId(null);
      setTab(next.initialAboutReleaseNotes ? 'about' : next.initialTab);
      setAboutReleaseNotes(next.initialAboutReleaseNotes);
      setMcpTab(next.initialMcpTab);
      setAgentKey(next.initialAgentKey);
      setFocusCli(next.initialCli);
    });
  }, [navSeq, navigate]);

  const TAB_LABELS: { id: Tab; label: string }[] = [
    { id: 'general', label: 'General' },
    { id: 'mcp', label: MCP_STR.install.tab },
    { id: 'links', label: 'Links' },
    { id: 'library', label: LIBRARY_STR.title },
    { id: 'appearance', label: 'Appearance' },
    { id: 'shortcuts', label: 'Shortcuts' },
    { id: 'skills', label: 'Skills' },
    { id: 'about', label: 'About' },
  ];

  const leaveReleaseNotes = useCallback(() => {
    setAboutReleaseNotes(false);
    pendingReleaseNotesBtnFocusRef.current = true;
  }, []);

  const openReleaseNotes = useCallback(() => {
    setTab('about');
    setAboutReleaseNotes(true);
  }, []);

  const [libraryOrigin, setLibraryOrigin] = useState<LibraryCollection>();
  const [librarySelection, setLibrarySelection] = useState<string>();
  function returnToLibrary() {
    setLibrarySelection(libraryOrigin?.id);
    setLibraryOrigin(undefined);
    setTab('library');
    if (!libraryOrigin) libraryNavRef.current?.focus();
  }

  const nestedBack = useRef<BackHandler | null>(null);
  const registerBack = useCallback((handler: BackHandler | null) => {
    nestedBack.current = handler;
  }, []);
  const onEscape = () => {
    if (nestedBack.current?.()) return;
    if (aboutReleaseNotes) leaveReleaseNotes();
    else navigate(onClose);
  };
  useOverlayEntry('modal', onEscape);

  const mcpNavRef = useRef<HTMLButtonElement>(null);
  const libraryNavRef = useRef<HTMLButtonElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const pageRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (pageRef.current?.contains(document.activeElement)) return;
    backRef.current?.focus();
  }, []);

  return (
    <div ref={pageRef} className="settings-page" role="region" aria-label="Settings">
      <div className="settings__body">
        <nav className="settings__nav">
          <button
            ref={backRef}
            type="button"
            className="settings-page__back"
            onClick={() => navigate(onClose)}
          >
            <IconChevron size={14} />
            {CHROME_STR.settingsBack}
          </button>
          <SettingsMachinePicker
            machines={machines}
            value={picked?.machineId ?? null}
            onChange={selectMachine}
          />
          {(picked ? MACHINE_TABS : TAB_LABELS).map(({ id, label }) => (
            <button
              key={id}
              ref={id === 'library' ? libraryNavRef : id === 'mcp' ? mcpNavRef : undefined}
              className={`settings__navitem ${tab === id ? 'settings__navitem--active' : ''}`}
              onClick={() => {
                if (tab === id) return;
                navigate(() => {
                  setAboutReleaseNotes(false);
                  setLibraryOrigin(undefined);
                  setTab(id);
                });
              }}
            >
              {label}
              {id === 'mcp' && !!agentSetup.status?.attention.length && (
                <>
                  <span className="agent-setup-dot" aria-hidden="true" />
                  <span className="sr-only">{AGENT_SETUP_STR.attention}</span>
                </>
              )}
            </button>
          ))}
        </nav>

        <div
          ref={paneRef}
          className={`settings__pane${aboutReleaseNotes ? ' settings__pane--relnotes' : ''}${tab === 'mcp' ? ' settings__pane--mcp' : ''}${tab === 'library' && !picked ? ' settings__pane--library' : ''}`}
        >
          <SettingsTargetProvider machineId={picked?.machineId ?? null} loadMcp={tab === 'mcp'}>
            {picked ? (
              <RemoteSettingsPage
                tab={tab}
                mcpTab={mcpTab}
                onMcpTabChange={setMcpTab}
                registerBack={registerBack}
                onShowLocal={() => selectMachine(null)}
                onFileDirty={fileEdited}
              />
            ) : (
              <>
                {tab === 'appearance' && <Appearance settings={settings} update={update} />}
                {tab === 'general' && (
                  <General
                    settings={settings}
                    update={update}
                    agents={agents}
                    onSetChangesView={onSetChangesView}
                    serverConnected={serverConnected}
                    defaultAgentMissing={missingServerKeys?.includes('defaultAgentId') ?? false}
                  />
                )}
                {tab === 'mcp' && (
                  <LibraryNavigation.Provider value={libraryOrigin}>
                    {libraryOrigin && mcpTab === 'roles' && (
                      <button
                        type="button"
                        className="permissions-drawer__link library-return"
                        onClick={returnToLibrary}
                      >
                        ‹ Back to Library · {libraryOrigin.name}
                      </button>
                    )}
                    <McpSection
                      tab={mcpTab}
                      controllers={
                        network?.links.flatMap((link) =>
                          link.trust === 'own' && link.controller && link.state !== 'revoked'
                            ? [{ machineId: link.machineId, name: link.name }]
                            : [],
                        ) ?? []
                      }
                      settings={
                        <McpTab
                          agentSetup={agentSetup}
                          projectPath={projectPath}
                          focusCli={focusCli}
                          onFocusCliSpent={spendFocusCli}
                          serverConnected={serverConnected}
                        />
                      }
                      serverConnected={serverConnected}
                      sessions={permissionSessions ?? []}
                      exceptionSeed={activityExceptionSeed}
                      onExceptionSeedConsumed={onActivityExceptionSeedConsumed}
                      focusedAgentKey={agentKey}
                      onFocusAgentSpent={spendAgentKey}
                      onOpenSessionActivity={onOpenSessionActivity}
                      onRelaunchPermissionSession={onRelaunchPermissionSession}
                      activityScope={activityScope}
                      activityMachines={activityMachines}
                      onAddActivityException={onAddActivityException}
                      registerBack={registerBack}
                    />
                  </LibraryNavigation.Provider>
                )}
                {tab === 'links' && (
                  <LinksTab
                    key={navSeq}
                    initialLinkId={initialLinkId}
                    onOpenConnection={onOpenConnection}
                    onOpenRequest={onOpenRequest}
                    onOpenActivity={
                      onOpenActivity ? (machineId) => onOpenActivity({ machineId }) : undefined
                    }
                  />
                )}
                {tab === 'library' && (
                  <LibrarySettings
                    initialId={librarySelection}
                    registerBack={registerBack}
                    onActivity={() => {
                      setLibraryOrigin(undefined);
                      setMcpTab('activity');
                      setTab('mcp');
                      mcpNavRef.current?.focus();
                    }}
                    onManageAccess={(collection) => {
                      setLibraryOrigin(collection);
                      setMcpTab('roles');
                      setTab('mcp');
                      mcpNavRef.current?.focus();
                    }}
                  />
                )}
                {tab === 'shortcuts' && <ShortcutsTab settings={settings} update={update} />}
                {tab === 'skills' && <Skills projectPath={projectPath} />}
                {tab === 'about' &&
                  (aboutReleaseNotes ? (
                    <AboutReleaseNotes
                      installedVersion={about?.version}
                      onBack={leaveReleaseNotes}
                    />
                  ) : (
                    <About
                      about={about}
                      updateStatus={updateStatus ?? null}
                      onCheckUpdate={onCheckUpdate ?? (() => {})}
                      onRelaunch={onRelaunch ?? (() => {})}
                      releaseNotesBtnRef={releaseNotesBtnRef}
                      onShowReleaseNotes={openReleaseNotes}
                    />
                  ))}
              </>
            )}
          </SettingsTargetProvider>
        </div>
      </div>
      {leaveDialog && <ConfirmDialog state={leaveDialog} onClose={() => setLeaveDialog(null)} />}
    </div>
  );
}

type LauncherView = Extract<ConfigResult, { op: 'launchers' }>;
type RemoteKey = keyof RemoteSettings;

function RemoteSettingsPage({
  tab,
  mcpTab,
  onMcpTabChange,
  registerBack,
  onShowLocal,
  onFileDirty,
}: {
  tab: Tab;
  mcpTab: McpTabId;
  onMcpTabChange(tab: McpTabId): void;
  registerBack(handler: BackHandler | null): void;
  onShowLocal(): void;
  onFileDirty(dirty: boolean): void;
}) {
  const target = useSettingsTarget();
  const { hasValues, sessionRules } = useSettingsTargetDetail();
  const network = useNetworkState();
  const { machine, state } = target;
  const config = useRef(target.config);
  config.current = target.config;
  const live = machine?.state === 'up' || machine?.state === 'degraded';
  const [launchers, setLaunchers] = useState<LauncherView>();
  const [launcherError, setLauncherError] = useState<{ op: ConfigOp; message: string }>();
  const [busy, setBusy] = useState(false);
  const [commandLine, setCommandLine] = useState('');
  const [launcherLabel, setLauncherLabel] = useState('');
  const [connectError, setConnectError] = useState('');
  const [connecting, setConnecting] = useState(false);
  const [updateReview, setUpdateReview] = useState(false);
  const mounted = useRef(false);
  const launcherRequest = useRef(0);
  const load = useCallback(async (op: ConfigOp) => {
    const id = ++launcherRequest.current;
    const reply = await config.current(op);
    if (!mounted.current || launcherRequest.current !== id) return;
    if (reply.ok && reply.result.op === 'launchers') {
      setLaunchers(reply.result);
      setLauncherError(undefined);
      if (op.op === 'launchers.add') {
        setCommandLine('');
        setLauncherLabel('');
      }
    } else {
      setLauncherError({
        op,
        message: reply.ok ? 'The machine returned an unexpected result.' : reply.message,
      });
    }
    setBusy(false);
  }, []);
  const launcherBusy = useRef(busy);
  launcherBusy.current = busy;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const machineId = machine?.machineId;
  const canLoadLaunchers = live && (state.kind === 'ready' || state.kind === 'readonly');
  useEffect(() => {
    if (!machineId || !canLoadLaunchers || (tab !== 'general' && tab !== 'agents')) return;
    void load({ op: 'launchers.get' });
    return subscribe((event) => {
      if (
        event.type === 'remote:configChanged' &&
        event.machineId === machineId &&
        event.revs.launchers &&
        !launcherBusy.current
      ) {
        void load({ op: 'launchers.get' });
      }
    });
  }, [canLoadLaunchers, load, machineId, tab]);
  if (!machine) return null;

  function changeLauncher(op: ConfigOp) {
    if (!live || busy) return;
    launcherBusy.current = true;
    setBusy(true);
    void load(op);
  }

  async function reconnect(update: boolean) {
    if (!machineId || connecting) return;
    setConnecting(true);
    setConnectError('');
    if (update) {
      const reply = await requestHost(
        (requestId) => ({ type: 'remote:update', requestId, machineId }),
        ['remote:updateResult'],
        132_000,
      );
      if (!mounted.current) return;
      if (reply?.error !== null) setConnectError(reply?.error ?? 'The update did not answer.');
      else target.reload();
    } else {
      const reply = await connectMachine(machineId);
      if (!mounted.current) return;
      if (!reply.ok) setConnectError('Could not reconnect. Try again.');
      else target.reload();
    }
    setConnecting(false);
  }

  const heading = MACHINE_TABS.find(({ id }) => id === tab)?.label ?? 'General';
  const showFile = state.kind !== 'old' && (tab === 'agents' || tab === 'limits');
  const { values } = target;
  const disabled = (key: RemoteKey) => state.kind !== 'ready' || target.status(key) === 'saving';
  const toggle = (
    key:
      | 'restoreSessions'
      | 'autoRelaunchStale'
      | 'trackCwd'
      | 'scrollbackPersistence'
      | 'conduitMcp',
    label: string,
  ) => (
    <div className="settings-remote-control">
      <Toggle
        value={values[key]}
        ariaLabel={label}
        disabled={disabled(key)}
        onChange={(value) => target.set(key, value)}
      />
      <SettingFeedback field={key} current={values[key] ? 'On' : 'Off'} />
    </div>
  );
  return (
    <div className="settings-machine-page">
      <h1>
        {heading} on {machine.name}
      </h1>
      {tab !== 'library' || state.kind === 'old' ? (
        <SettingsMachineState
          target={target}
          hasValues={hasValues}
          onConnect={() => void reconnect(false)}
          onUpdate={() => setUpdateReview(true)}
        />
      ) : null}
      {connecting && (
        <p role="status" className="settools__hint">
          Connecting to {machine.name}…
        </p>
      )}
      {connectError && (
        <p role="status" className="settools__hint">
          {connectError}
        </p>
      )}
      {updateReview && (
        <ConfirmDialog
          state={{
            title: `Update Conduit on ${machine.name}?`,
            message: `Installs the current version of Conduit on ${machine.name} over SSH and reconnects it here.`,
            confirmLabel: `Update ${machine.name}`,
            focusCancel: true,
            onConfirm: () => void reconnect(true),
          }}
          onClose={() => setUpdateReview(false)}
        />
      )}
      {state.kind !== 'old' && tab === 'library' && (
        <RemoteLibrarySettings onShowLocal={onShowLocal} />
      )}
      {tab === 'mcp' && (
        <McpSection
          tab={state.kind === 'old' && mcpTab === 'activity' ? 'agents' : mcpTab}
          mcp={target.mcp}
          machineName={machine.name}
          onTabChange={onMcpTabChange}
          serverConnected={machine.state !== 'revoked'}
          activityAvailable={state.kind !== 'old'}
          sessions={[]}
          sessionLabels={Object.fromEntries(
            (
              network?.links.find(({ machineId }) => machineId === machine.machineId)?.snapshot
                ?.sessions ?? []
            ).map(({ sessionId, label }) => [sessionId, label]),
          )}
          controllers={(
            sessionRules?.controllers ??
            (network ? [{ machineId: network.machineId, name: 'This computer' }] : [])
          ).map((controller) =>
            controller.machineId === network?.machineId
              ? { ...controller, name: 'This computer' }
              : controller,
          )}
          spaceName={(id) => machineSpaceName(machine.name, sessionRules?.spaces ?? [], id)}
          activityMachines={[]}
          activityScope={{}}
          registerBack={registerBack}
          settings={
            state.kind !== 'old' && (
              <>
                {hasValues && (
                  <SetGroup title={MCP_STR.settingsTitle}>
                    <Section title={MCP_STR.settingsToggle} desc={MCP_STR.settingsDesc}>
                      {toggle('conduitMcp', MCP_STR.settingsToggle)}
                    </Section>
                    {!values.conduitMcp && (
                      <p className="settools__hint">{MCP_STR.install.masterOffHint}</p>
                    )}
                  </SetGroup>
                )}
                <RemoteAgentSetup
                  machineId={machine.machineId}
                  config={target.config}
                  connected={state.kind === 'ready'}
                />
              </>
            )
          }
        />
      )}
      {state.kind !== 'old' && tab === 'general' && hasValues && (
        <>
          <SetGroup title="Sessions">
            <Section title="Default terminal">
              <div className="settings-remote-control">
                <SelectField
                  ariaLabel="Default terminal"
                  value={values.defaultAgentId}
                  disabled={disabled('defaultAgentId') || !launchers}
                  options={[
                    { value: '', label: 'Ask each time' },
                    ...(launchers?.agents ?? []).map(({ id, label }) => ({ value: id, label })),
                  ]}
                  onChange={(value) => target.set('defaultAgentId', value)}
                />
                <SettingFeedback
                  field="defaultAgentId"
                  current={
                    launchers?.agents.find(({ id }) => id === values.defaultAgentId)?.label ??
                    (values.defaultAgentId || 'Ask each time')
                  }
                />
              </div>
            </Section>
            <Section title="Restore sessions on launch">
              {toggle('restoreSessions', 'Restore sessions on launch')}
            </Section>
            <Section title="Relaunch unfinished sessions on startup">
              {toggle('autoRelaunchStale', 'Relaunch unfinished sessions on startup')}
            </Section>
            <Section title="Save terminal scrollback">
              {toggle('scrollbackPersistence', 'Save terminal scrollback')}
            </Section>
          </SetGroup>
          <SetGroup title="Workspace">
            <Section title="Track live working directory">
              {toggle('trackCwd', 'Track live working directory')}
            </Section>
            <Section title="Machine name">
              <RemoteMachineName onDirtyChange={onFileDirty} />
            </Section>
          </SetGroup>
          <SetGroup title="Usage limits">
            <Section title="Resume automatically after a usage limit">
              <div className="settings-remote-control">
                <SelectField
                  ariaLabel="Resume automatically after a usage limit"
                  value={values.autoResume}
                  disabled={disabled('autoResume')}
                  options={[
                    { value: 'on', label: 'Arm it' },
                    { value: 'ask', label: 'Ask me' },
                    { value: 'off', label: 'Off' },
                  ]}
                  onChange={(value) => target.set('autoResume', value as AutoResumeMode)}
                />
                <SettingFeedback
                  field="autoResume"
                  current={
                    values.autoResume === 'on'
                      ? 'Arm it'
                      : values.autoResume === 'ask'
                        ? 'Ask me'
                        : 'Off'
                  }
                />
              </div>
            </Section>
          </SetGroup>
        </>
      )}
      {showFile && (
        <ConfigFileEditor
          key={tab}
          file={tab === 'agents' ? 'agents' : 'limits'}
          target={target}
          onDirtyChange={onFileDirty}
        />
      )}
      {state.kind !== 'old' && tab === 'agents' && (
        <SetGroup title="Launchers">
          {launchers?.launchers.map(({ id, kind }) => (
            <Section
              key={id}
              title={launchers.agents.find((agent) => agent.id === id)?.label ?? id}
            >
              {kind === 'custom' && (
                <button
                  type="button"
                  className="btn btn--sm"
                  disabled={!live || busy}
                  aria-label={`Remove ${launchers.agents.find((agent) => agent.id === id)?.label ?? id}`}
                  onClick={() => changeLauncher({ op: 'launchers.remove', id })}
                >
                  Remove
                </button>
              )}
            </Section>
          ))}
          <Section title="Add a launcher">
            <form
              className="settings-launcher-form"
              onSubmit={(event) => {
                event.preventDefault();
                changeLauncher({ op: 'launchers.add', commandLine, label: launcherLabel || null });
              }}
            >
              <input
                className="settings-machine-input"
                aria-label="Command"
                placeholder="Command"
                disabled={!live || busy}
                value={commandLine}
                onChange={(event) => setCommandLine(event.currentTarget.value)}
              />
              <input
                className="settings-machine-input"
                aria-label="Optional label"
                placeholder="Label (optional)"
                disabled={!live || busy}
                value={launcherLabel}
                onChange={(event) => setLauncherLabel(event.currentTarget.value)}
              />
              <button
                type="submit"
                className="btn btn--sm"
                disabled={!live || busy || !commandLine.trim()}
              >
                Add
              </button>
              <button
                type="button"
                className="btn btn--sm"
                disabled={!live || busy}
                onClick={() => changeLauncher({ op: 'launchers.rescan' })}
              >
                Rescan
              </button>
            </form>
          </Section>
        </SetGroup>
      )}
      {launcherError && (tab === 'agents' || tab === 'general') && (
        <ConflictLine
          machine={machine.name}
          state={{
            kind: 'unsaved',
            message: launcherError.message,
            onTryAgain: () => changeLauncher(launcherError.op),
          }}
        />
      )}
    </div>
  );
}

function RemoteMachineName({ onDirtyChange }: { onDirtyChange(dirty: boolean): void }) {
  const target = useSettingsTarget();
  const value = target.values.networkSelfName;
  const [draft, setDraft] = useState<string | null>(null);
  const dirty = draft !== null && draft !== value;
  const disabled = target.state.kind !== 'ready' || target.status('networkSelfName') === 'saving';
  useEffect(() => {
    onDirtyChange(dirty);
    return () => onDirtyChange(false);
  }, [dirty, onDirtyChange]);
  return (
    <div className="settings-remote-control">
      <form
        className="settings-launcher-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (draft === null || !dirty || disabled) return;
          target.set('networkSelfName', draft);
          setDraft(null);
        }}
      >
        <input
          aria-label="Machine name"
          className="settings-machine-input"
          value={draft ?? value}
          placeholder={target.machine?.name}
          disabled={disabled}
          onChange={(event) => setDraft(event.currentTarget.value)}
        />
        <button type="submit" className="btn btn--sm" disabled={!dirty || disabled}>
          Save name
        </button>
      </form>
      <SettingFeedback field="networkSelfName" current={value || target.machine?.name || ''} />
    </div>
  );
}

function SettingFeedback({ field, current }: { field: RemoteKey; current: string }) {
  const target: SettingsTarget = useSettingsTarget();
  const { error } = useSettingsTargetDetail();
  const status = target.status(field);
  const acceptServer = target.useTheirs;
  if (!target.machine || status === 'idle') return null;
  if (status === 'saving')
    return (
      <span role="status" className="settools__hint">
        Saving…
      </span>
    );
  return (
    <ConflictLine
      machine={target.machine.name}
      state={
        status === 'stale'
          ? {
              kind: 'stale',
              current,
              onApplyMine: () => target.applyMine(field),
              onUseTheirs: () => acceptServer(field),
            }
          : {
              kind: 'unsaved',
              message: error(field) ?? 'Try the change again.',
              onTryAgain: () => target.retry(field),
            }
      }
    />
  );
}

function LinksTab({
  initialLinkId,
  onOpenConnection,
  onOpenRequest,
  onOpenActivity,
}: {
  initialLinkId?: string;
  onOpenConnection: (id: string) => void;
  onOpenRequest?: (id: string) => void;
  onOpenActivity?: (machineId: string) => void;
}) {
  const network = useNetworkState();
  const mcp = useConduitMcp();
  const links = network?.links.filter(visibleLink) ?? [];
  const [selectedLinkId, setSelectedLinkId] = useState(initialLinkId);
  const link =
    links.find((item) => item.linkId === selectedLinkId && item.trust === 'own') ??
    links.find((item) => item.trust === 'own');
  return (
    <section className="settings-links">
      <h2>Links</h2>
      <ul className="settings-links__list">
        {links.map((item) => {
          const machine = network?.machines.find(
            (candidate) => candidate.machine_id === item.machineId,
          );
          const name = machine?.machine ?? item.name;
          const status = linkStatus(
            name,
            machine?.state ?? item.state,
            machine?.last_seen ?? item.since,
          );
          return (
            <li key={item.linkId} className="settings-links__item">
              <button
                type="button"
                className="settings-links__row"
                aria-label={status.label}
                onClick={() => {
                  if (item.trust === 'guest') onOpenConnection(item.linkId);
                  else if (machine) onOpenConnection(item.machineId);
                  else setSelectedLinkId(item.linkId);
                }}
              >
                <ConnectionTile kind={item.trust === 'guest' ? 'person' : 'machine'} name={name} />
                <bdi className="connection-row__name">{name}</bdi>
              </button>
              {item.trust === 'own' && (
                <button
                  type="button"
                  className="btn btn--sm"
                  aria-pressed={item.linkId === link?.linkId}
                  aria-label={`Rules for ${name}`}
                  onClick={() => setSelectedLinkId(item.linkId)}
                >
                  Rules
                </button>
              )}
              <span className="connection-status" data-tone={status.tone}>
                {status.word || 'online'}
              </span>
            </li>
          );
        })}
      </ul>
      {links.length === 0 && <p>{network ? 'No connections yet.' : 'Loading links…'}</p>}
      {network && link && (
        <OwnMachinePermissions
          key={link.machineId}
          link={link}
          remote={
            mcp.state?.policy.machines.find((machine) => machine.machineId === link.machineId) ??
            null
          }
          mcp={mcp}
          onOpenRequest={onOpenRequest}
          onOpenActivity={onOpenActivity ? () => onOpenActivity(link.machineId) : undefined}
          sshController={
            link.transport === 'ssh' &&
            network.machines.some((machine) => machine.machine_id === link.machineId)
          }
        />
      )}
    </section>
  );
}

function Section({
  title,
  desc,
  children,
  controlClassName,
  id,
}: {
  title: string;
  desc?: React.ReactNode;
  id?: string;
  children: React.ReactNode;
  controlClassName?: string;
}) {
  return (
    <section className="set">
      <div className="set__label">
        <span id={id} className="set__title">
          {title}
        </span>
        {desc && (
          <span id={id ? `${id}-desc` : undefined} className="set__desc">
            {desc}
          </span>
        )}
      </div>
      <div className={`set__control${controlClassName ? ` ${controlClassName}` : ''}`}>
        {children}
      </div>
    </section>
  );
}

/** A heading + a bordered block of related controls within a settings tab. */
function SetGroup({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="setgroup">
      <h3 className="setgroup__title">{title}</h3>
      <div className="setgroup__body">{children}</div>
    </section>
  );
}

function installLabel(status: SkillStatus, bundledVersion: string): string {
  if (status === 'not-installed') return 'Install';
  if (status === 'update') return `Update to ${bundledVersion}`;
  return 'Reinstall';
}

/** The Skills tab: install Conduit's bundled agent skills into the open project or user-global. */
function Skills({ projectPath }: { projectPath: string | null }) {
  const [skills, setSkills] = useState<SkillInfo[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null); // `${id}:${dest}` in flight
  const [msg, setMsg] = useState<{ id: string; text: string; error: boolean } | null>(null);

  const refresh = () => listSkills(projectPath).then(setSkills);
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-list when the active project changes
  useEffect(() => {
    refresh();
  }, [projectPath]);

  const run = async (skill: SkillInfo, dest: SkillDestination) => {
    setBusy(`${skill.id}:${dest}`);
    setMsg(null);
    const res = await installSkill(skill.id, dest, projectPath);
    setBusy(null);
    if (res.ok) {
      const where = dest === 'project' ? 'this project' : 'your user profile';
      setMsg({ id: skill.id, text: `Installed to ${where}.`, error: false });
      await refresh();
    } else {
      setMsg({ id: skill.id, text: res.error, error: true });
    }
  };

  return (
    <div className="settings__tab">
      <SetGroup title="Agent skills">
        <p className="skills__intro">
          Install Conduit's skills so an agent working in a project knows how to read and update its{' '}
          <code>.conduit</code> artifacts. Choose where each skill lives — just this project, or
          your whole user profile.
        </p>
        {skills === null ? (
          <p className="skills__empty">Loading…</p>
        ) : skills.length === 0 ? (
          <p className="skills__empty">No bundled skills found.</p>
        ) : (
          <ul className="skills__list">
            {skills.map((s) => (
              <li key={s.id} className="skillrow">
                <div className="skillrow__info">
                  <div className="skillrow__head">
                    <span className="skillrow__name">{s.name}</span>
                    <span className="skillrow__ver">v{s.version}</span>
                  </div>
                  <p className="skillrow__desc">{s.description}</p>
                  {msg?.id === s.id && (
                    <p className={`skillrow__msg${msg.error ? ' skillrow__msg--error' : ''}`}>
                      {msg.text}
                    </p>
                  )}
                </div>
                <div className="skillrow__actions">
                  <button
                    type="button"
                    className="btn btn--sm"
                    disabled={!projectPath || busy !== null}
                    title={projectPath ? undefined : 'Open a folder to install here'}
                    onClick={() => run(s, 'project')}
                  >
                    {busy === `${s.id}:project`
                      ? 'Installing…'
                      : `${installLabel(s.project.status, s.version)} → project`}
                  </button>
                  <button
                    type="button"
                    className="btn btn--sm"
                    disabled={busy !== null}
                    onClick={() => run(s, 'global')}
                  >
                    {busy === `${s.id}:global`
                      ? 'Installing…'
                      : `${installLabel(s.global.status, s.version)} → user`}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </SetGroup>
    </div>
  );
}

/**
 * The theme picker's window miniature (8d): a tiny Conduit rather than three colour bands,
 * because two of the three themes are dark and the difference that matters is shape — the
 * radius and Neon's corner notch. It reads `ThemeDef.shape` rather than switching on the id,
 * so a fourth theme draws itself correctly without touching this.
 */
function ThemeSwatch({
  theme,
  active,
  onPick,
}: {
  theme: ThemeDef;
  active: boolean;
  onPick: () => void;
}) {
  const [ground, panel, accent] = theme.swatch;
  return (
    <button
      type="button"
      className={`swatch ${active ? 'swatch--active' : ''}`}
      aria-pressed={active}
      onClick={onPick}
    >
      <span
        className={`swatch__mini ${theme.shape === 'sharp' ? 'swatch__mini--sharp' : ''}`}
        style={{ background: ground }}
      >
        <span className="swatch__minirail" style={{ background: panel }} />
        <span className="swatch__minidoc">
          <span className="swatch__minibar" style={{ background: accent }} />
          <span className="swatch__minibar" style={{ background: panel }} />
          <span className="swatch__minibar" style={{ background: panel }} />
        </span>
      </span>
      <span className="swatch__name">{theme.label}</span>
      {active && (
        <span className="swatch__check">
          <IconCheck size={11} />
        </span>
      )}
    </button>
  );
}

/**
 * Four settings are seeded from the theme (both fonts, the code surface, the icon pack) and
 * follow it until the user picks one. Nothing on screen said so, which made the stickiness
 * look like a bug the first time a theme switch left a font alone. This is that state, and
 * the way back: "Reset to theme" hands the axis back to the theme in one click.
 */
function PinNote({ pinned, onFollow }: { pinned: boolean; onFollow: () => void }) {
  if (!pinned) return <span className="setpin">Follows theme</span>;
  return (
    <button type="button" className="setpin setpin--btn" onClick={onFollow}>
      Reset to theme
    </button>
  );
}

function Appearance({
  settings,
  update,
}: {
  settings: AppSettings;
  update: (p: Partial<AppSettings>) => void;
}) {
  const themeDef = THEME_DEFAULTS[settings.theme] ?? THEME_DEFAULTS[DEFAULT_SETTINGS.theme];

  // Routes a control id into its section; the controls keep their own labels/bindings.
  const renderControl = (id: AppearanceControlId): React.ReactNode => {
    switch (id) {
      case 'theme':
        return (
          <Section key={id} title="Theme" desc="Colour palette for the whole app">
            <div className="swatches">
              {THEMES.map((t) => (
                <ThemeSwatch
                  key={t.id}
                  theme={t}
                  active={settings.theme === t.id}
                  onPick={() => update({ theme: t.id })}
                />
              ))}
            </div>
          </Section>
        );
      case 'fontUi':
        return (
          <Section key={id} title="Interface font">
            <SelectField
              ariaLabel="Interface font"
              value={settings.fontUi}
              options={UI_FONTS.map((f) => ({ value: f.id, label: f.label }))}
              onChange={(v) => update({ fontUi: v })}
            />
            <PinNote
              pinned={settings.fontUiPinned}
              onFollow={() => update({ fontUi: themeDef.fontUi, fontUiPinned: false })}
            />
          </Section>
        );
      case 'fontMono':
        return (
          <Section key={id} title="Monospace font" desc="Code, paths, terminal labels">
            <SelectField
              ariaLabel="Monospace font"
              value={settings.fontMono}
              options={MONO_FONTS.map((f) => ({ value: f.id, label: f.label }))}
              onChange={(v) => update({ fontMono: v })}
            />
            <PinNote
              pinned={settings.fontMonoPinned}
              onFollow={() => update({ fontMono: themeDef.fontMono, fontMonoPinned: false })}
            />
          </Section>
        );
      case 'fontSize':
        return (
          <Section
            key={id}
            title="Font size"
            desc="Scales interface text; the editor keeps its own"
          >
            <Segmented<FontSize>
              value={settings.fontSize}
              options={[
                { id: 'small', label: 'S' },
                { id: 'medium', label: 'M' },
                { id: 'large', label: 'L' },
                { id: 'xlarge', label: 'XL' },
              ]}
              onChange={(v) => update({ fontSize: v })}
            />
          </Section>
        );
      case 'density':
        return (
          <Section key={id} title="Density" desc="Compact tightens rows, bars and padding">
            <Segmented<Density>
              value={settings.density}
              options={[
                { id: 'comfortable', label: 'Comfortable' },
                { id: 'compact', label: 'Compact' },
              ]}
              onChange={(v) => update({ density: v })}
            />
          </Section>
        );
      case 'background':
        return (
          <Section key={id} title="Background">
            {/* A dropdown, not a segmented control: six options do not fit the control
                column, and 8d draws it as a picker. */}
            <SelectField
              ariaLabel="Background"
              value={settings.background}
              options={BG_OPTS.map((o) => ({ value: o.id, label: o.label }))}
              onChange={(v) => update({ background: v as Background })}
            />
          </Section>
        );
      case 'bgIntensity':
        if (settings.background === 'none') return null;
        return (
          <Section key={id} title="Intensity" desc="How strong the backdrop appears">
            <Segmented<BgIntensity>
              value={settings.bgIntensity}
              options={[
                { id: 'subtle', label: 'Subtle' },
                { id: 'balanced', label: 'Balanced' },
                { id: 'vivid', label: 'Vivid' },
              ]}
              onChange={(v) => update({ bgIntensity: v })}
            />
          </Section>
        );
      case 'surfaceOpacity':
        if (settings.background === 'none') return null;
        return (
          <Section
            key={id}
            title="Surface opacity"
            desc="Lower lets more of the backdrop through the panels and terminal"
          >
            <Slider
              min={0}
              max={100}
              step={1}
              value={Math.round(settings.surfaceOpacity * 100)}
              format={(n) => `.${String(n).padStart(2, '0')}`}
              onChange={(n) => update({ surfaceOpacity: n / 100 })}
            />
          </Section>
        );
      case 'bgBlur':
        if (settings.background === 'none') return null;
        return (
          <Section key={id} title="Background blur" desc="0 keeps the backdrop crisp">
            <Slider
              min={0}
              max={24}
              step={1}
              value={settings.bgBlur}
              format={(n) => String(n)}
              onChange={(n) => update({ bgBlur: n })}
            />
          </Section>
        );
      case 'customShader':
        if (settings.background !== 'shader') return null;
        return <CustomShaderEditor key={id} settings={settings} update={update} />;
      case 'wordWrap':
        return (
          <Section
            key={id}
            title="Word wrap"
            desc="Soft-wrap long lines instead of scrolling (Alt+Z in the editor)"
          >
            <Toggle value={settings.wordWrap} onChange={(v) => update({ wordWrap: v })} />
          </Section>
        );
      case 'editorMinimap':
        return (
          <Section
            key={id}
            title="Minimap"
            desc="Show the document map beside the scrollbar, with change marks"
          >
            <Toggle value={settings.editorMinimap} onChange={(v) => update({ editorMinimap: v })} />
          </Section>
        );
      case 'editorChangeMarkers':
        return (
          <Section
            key={id}
            title="Change markers"
            desc="Mark lines that differ from HEAD in the gutter, ruler and minimap"
          >
            <Toggle
              value={settings.editorChangeMarkers}
              onChange={(v) => update({ editorChangeMarkers: v })}
            />
          </Section>
        );
      case 'autoSave':
        return (
          <Fragment key={id}>
            <Section title={AUTO_SAVE_COPY.settingLabel} desc={AUTO_SAVE_COPY.settingDesc}>
              <SelectField
                ariaLabel={AUTO_SAVE_COPY.settingLabel}
                value={settings.autoSave}
                options={AUTO_SAVE_MODES.map((m) => ({
                  value: m,
                  label: AUTO_SAVE_COPY.modeLabels[m],
                }))}
                onChange={(v) => update({ autoSave: v as AutoSaveMode })}
              />
            </Section>
            {settings.autoSave === 'afterDelay' && (
              <Section key="autoSaveDelay" title={AUTO_SAVE_COPY.delayLabel}>
                <AutoSaveDelayField
                  value={settings.autoSaveDelay}
                  onCommit={(ms) => update({ autoSaveDelay: ms })}
                />
              </Section>
            )}
          </Fragment>
        );
      case 'htmlDefaultView':
        return (
          <Section
            key={id}
            title="HTML files open as"
            desc="Whether an .html or .htm tab starts on the rendered page or its source"
          >
            <SelectField
              ariaLabel="HTML files open as"
              value={settings.htmlDefaultView}
              options={[
                { value: 'preview', label: 'Rendered page' },
                { value: 'source', label: 'Source' },
              ]}
              onChange={(v) => update({ htmlDefaultView: v as HtmlDefaultView })}
            />
          </Section>
        );
      case 'surfaceColor':
        return (
          <Section key={id} title="Code surface" desc="Tint behind editor and diff bodies">
            <ColorField
              value={settings.surfaceColor}
              onChange={(v) => update({ surfaceColor: v })}
            />
            <PinNote
              pinned={settings.surfaceColorPinned}
              onFollow={() =>
                update({ surfaceColor: themeDef.surfaceColor, surfaceColorPinned: false })
              }
            />
          </Section>
        );
      case 'codeOpacity':
        return (
          <Section key={id} title="Code opacity" desc="Lower lets the panel show through">
            <Slider
              min={0}
              max={100}
              step={1}
              value={Math.round(settings.codeOpacity * 100)}
              format={(n) => (n === 100 ? '1.0' : `.${String(n).padStart(2, '0')}`)}
              onChange={(n) => update({ codeOpacity: n / 100 })}
            />
          </Section>
        );
      case 'iconPack':
        return (
          <Section key={id} title="File icons" desc="Icons next to files in the Explorer">
            <Segmented<IconPack>
              value={settings.iconPack}
              options={[
                { id: 'none', label: 'None' },
                { id: 'minimal', label: 'Minimal' },
                { id: 'colored', label: 'Colored' },
              ]}
              onChange={(v) => update({ iconPack: v })}
            />
            <PinNote
              pinned={settings.iconPackPinned}
              onFollow={() => update({ iconPack: themeDef.iconPack, iconPackPinned: false })}
            />
          </Section>
        );
      case 'sessionCard':
        return <AgentRowSection key={id} />;
    }
  };

  return (
    <>
      {APPEARANCE_SECTIONS.map((sec) => (
        <SetGroup key={sec.id} title={sec.title}>
          {sec.controls.map(renderControl)}
        </SetGroup>
      ))}
    </>
  );
}

/** Native colour picker + the hex value, kept in sync. Emits `#rrggbb` (lowercase). */
function ColorField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <div className="colorfield">
      <input
        className="colorfield__swatch"
        type="color"
        value={value}
        aria-label="Code block background colour"
        onChange={(e) => onChange(e.target.value)}
      />
      <span className="colorfield__hex">{value.toUpperCase()}</span>
    </div>
  );
}

/** The agent row has no configurable fields any more (spec §6); this shows what one looks like. */
function AgentRowSection() {
  return (
    <section className="set set--col">
      <div className="set__label">
        <span className="set__title">Agent row</span>
        <span className="set__desc">Status, age and actions follow each agent in the sidebar</span>
      </div>
      <div className="cardcfg">
        <div className="cardcfg__preview">
          <span className="cardcfg__previewlabel">Preview</span>
          <AgentRowPreview />
        </div>
      </div>
    </section>
  );
}

export function CustomShaderEditor({
  settings,
  update,
}: {
  settings: AppSettings;
  update: (p: Partial<AppSettings>) => void;
}) {
  const initial = settings.customShader || DEFAULT_CUSTOM;
  const [src, setSrc] = useState(initial);
  const [status, setStatus] = useState<{ ok: boolean; log: string }>({ ok: true, log: '' });

  // Validate (debounced) and persist valid shaders.
  useEffect(() => {
    const t = setTimeout(() => {
      const res = validateShader(src);
      setStatus(res);
      if (res.ok) update({ customShader: src });
    }, 350);
    return () => clearTimeout(t);
  }, [src, update]);

  // The unclaimed-drop guard marks every Files drag 'none'; setting the effect is what claims it.
  const onDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    const file = e.dataTransfer.files[0];
    if (file) file.text().then(setSrc);
  };

  return (
    <section className="set set--col">
      <div className="set__label">
        <span className="set__title">Custom shader</span>
        <span className="set__desc">
          GLSL fragment shader. Available uniforms: u_res, u_time, u_c1/u_c2/u_c3 (theme colours),
          u_alpha. Drag a .glsl/.frag file onto the editor to load it.
        </span>
      </div>
      <div className="shadered">
        <textarea
          className="shadered__ta"
          spellCheck={false}
          value={src}
          onChange={(e) => setSrc(e.target.value)}
          onDragOver={onDragOver}
          onDrop={onDrop}
        />
        <div className="shadered__foot">
          <span
            className={`shadered__status ${status.ok ? 'shadered__status--ok' : 'shadered__status--err'}`}
          >
            {status.ok ? '✓ compiles' : `✗ ${status.log.split('\n')[0]}`}
          </span>
          <button className="btn" onClick={() => setSrc(DEFAULT_CUSTOM)}>
            Reset to template
          </button>
        </div>
      </div>
    </section>
  );
}

function Segmented<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: { id: T; label: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <div className="seg">
      {options.map((o) => (
        <button
          key={o.id}
          className={`seg__btn ${value === o.id ? 'seg__btn--active' : ''}`}
          onClick={() => onChange(o.id)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

function Slider({
  min,
  max,
  step,
  value,
  onChange,
  format,
}: {
  min: number;
  max: number;
  step: number;
  value: number;
  onChange: (v: number) => void;
  format: (v: number) => string;
}) {
  // The track fills up to the thumb (5c/5f), which a native range input cannot express —
  // the ratio has to reach CSS as a value.
  const pct = max > min ? ((value - min) / (max - min)) * 100 : 0;
  return (
    <div className="range-slider" style={{ '--slider-fill': `${pct}%` } as React.CSSProperties}>
      <input
        className="range-slider__range"
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      <span className="range-slider__val">{format(value)}</span>
    </div>
  );
}

function McpTab({
  agentSetup,
  projectPath,
  focusCli,
  onFocusCliSpent,
  serverConnected,
}: {
  agentSetup: ReturnType<typeof useAgentSetup>;
  projectPath: string | null;
  focusCli?: AgentCli;
  onFocusCliSpent: () => void;
  serverConnected: boolean;
}) {
  const S = MCP_STR.install;
  const { settings, update } = useSettings();
  const target = useSettingsTarget();
  const install = useMcpInstall(projectPath);
  return (
    <>
      <SetGroup title={MCP_STR.settingsTitle}>
        <Section title={MCP_STR.settingsToggle} desc={MCP_STR.settingsDesc}>
          <Toggle
            value={target.values.conduitMcp}
            disabled={!serverConnected}
            onChange={(v) => target.set('conduitMcp', v)}
          />
        </Section>
        {!serverConnected && (
          <p className="settools__hint">Connect to Conduit to change these settings.</p>
        )}
        <p className="settools__hint">{S.messagingNotices}</p>
        <p className="settools__hint">{S.singleGate}</p>
        {!target.values.conduitMcp && <p className="settools__hint">{S.masterOffHint}</p>}
      </SetGroup>

      <AgentSetupGroup
        setup={agentSetup}
        connected={serverConnected}
        focusCli={focusCli}
        spendFocus={onFocusCliSpent}
      />
      {projectPath !== null && (
        <section className="setgroup" aria-label={S.projectTitle}>
          <div className="setgroup__body">
            <McpProjectEntries
              status={install.status}
              projectPath={projectPath}
              onAct={install.act}
            />
          </div>
        </section>
      )}

      <SetGroup title={S.suggestTitle}>
        <Section title={S.suggestToggle} desc={S.suggestDesc}>
          <Toggle
            value={settings.mcpInstallSuggest}
            // Turning suggestions back on forgets every "Don't suggest again" (spec §3.6).
            onChange={(v) =>
              update(
                v
                  ? { mcpInstallSuggest: true, mcpInstallPromptDismissed: {} }
                  : { mcpInstallSuggest: false },
              )
            }
          />
        </Section>
      </SetGroup>
    </>
  );
}

function FileManagerSetting() {
  const id = useId();
  const [status, setStatus] = useState<FileManagerStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    fileManagerIntegration().then(
      (result) => {
        if (active) setStatus(result);
      },
      (error: unknown) => {
        if (active) setError(String(error));
      },
    );
    return () => {
      active = false;
    };
  }, []);

  async function change(enabled: boolean) {
    setBusy(true);
    setError('');
    try {
      setStatus(await fileManagerIntegration(enabled));
    } catch (error) {
      setError(String(error));
    } finally {
      setBusy(false);
    }
  }

  if (!status && !error) return null;
  const desc =
    status?.notice === 'missing-nautilus' ? (
      <>
        On, but GNOME Files needs python3-nautilus. <code>sudo apt install python3-nautilus</code>
      </>
    ) : (
      <>
        {status?.enabled ? 'On' : 'Off'}
        {status?.notice === 'restart-files' && ' · Restart Files to see it'}
      </>
    );
  return (
    <Section id={id} title="Open in Conduit from the file manager" desc={error || desc}>
      <Toggle
        value={status?.enabled ?? false}
        disabled={busy || !status}
        labelledBy={id}
        describedBy={`${id}-desc`}
        onChange={(enabled) => void change(enabled)}
      />
    </Section>
  );
}

function General({
  settings,
  update,
  agents,
  onSetChangesView,
  serverConnected,
  defaultAgentMissing,
}: {
  settings: AppSettings;
  update: (p: Partial<AppSettings>) => void;
  agents: AgentDefinition[];
  onSetChangesView: (view: ChangesViewMode) => void;
  serverConnected: boolean;
  defaultAgentMissing: boolean;
}) {
  const target = useSettingsTarget();
  return (
    <>
      <SetGroup title="Sessions">
        <Section
          title="Default terminal"
          desc={
            defaultAgentMissing
              ? 'Conduit’s background server is older. Restart it to change this.'
              : 'Pre-selected when opening a folder with no remembered shell'
          }
        >
          <SelectField
            ariaLabel="Default terminal"
            disabled={!serverConnected || defaultAgentMissing}
            value={target.values.defaultAgentId}
            options={[
              { value: '', label: 'Ask each time' },
              ...agents.map((a) => ({ value: a.id, label: a.label })),
            ]}
            onChange={(v) => target.set('defaultAgentId', v)}
          />
        </Section>
        <Section title="Ask how to open files and folders from the OS">
          <Toggle
            value={settings.askOsOpen}
            onChange={(v) => update({ askOsOpen: v })}
            ariaLabel="Ask how to open files and folders from the OS"
          />
        </Section>
        <Section
          title="Restore sessions on launch"
          desc="Reopen previous sessions (as stale) when the app starts"
        >
          <Toggle
            value={target.values.restoreSessions}
            disabled={!serverConnected}
            onChange={(v) => target.set('restoreSessions', v)}
          />
        </Section>
        <Section
          title="Relaunch unfinished sessions on startup"
          desc="Automatically restart stale sessions when the app opens. Re-runs each session's command — only enable if that is safe for your workflow."
        >
          <Toggle
            value={target.values.autoRelaunchStale}
            disabled={!serverConnected}
            onChange={(v) => target.set('autoRelaunchStale', v)}
          />
        </Section>
        <Section title="Auto-switch to new session" desc="Focus a session as soon as it's created">
          <Toggle
            value={settings.autoSwitchSession}
            onChange={(v) => update({ autoSwitchSession: v })}
          />
        </Section>
        <Section
          title="Confirm before closing a running session"
          desc="Ask before terminating a live terminal"
        >
          <Toggle
            value={settings.confirmCloseRunning}
            onChange={(v) => update({ confirmCloseRunning: v })}
          />
        </Section>
      </SetGroup>

      <SetGroup title="Workspace">
        <FileManagerSetting />
        <Section
          title="Track live working directory"
          desc="Re-root the Files and Changes views when the terminal reports a new working directory via OSC escape sequences"
        >
          <Toggle
            value={target.values.trackCwd}
            disabled={!serverConnected}
            onChange={(v) => target.set('trackCwd', v)}
          />
        </Section>
        <Section
          title="Changes view"
          desc="Show every repo of the session, or only the active one."
        >
          <SelectField
            ariaLabel="Changes view"
            value={settings.changesView}
            options={[
              { value: 'all', label: 'All repos' },
              { value: 'active', label: 'Active repo' },
            ]}
            onChange={(v) => onSetChangesView(v as ChangesViewMode)}
          />
        </Section>
      </SetGroup>

      <SetGroup title="Notifications">
        <Section
          title="OS notifications when a background session finishes"
          desc="Taskbar flash and system notification when a session completes while the window is not focused"
        >
          <Toggle value={settings.osAttention} onChange={(v) => update({ osAttention: v })} />
        </Section>
        <Section
          title="Resume automatically after a usage limit"
          desc="When a session says it hit a usage limit and names a reset time, arm a Continue for just after the reset. Ask me asks first; Off never resumes."
        >
          <SelectField
            ariaLabel="Resume automatically after a usage limit"
            value={target.values.autoResume}
            disabled={!serverConnected}
            options={[
              { value: 'on', label: 'Arm it' },
              { value: 'ask', label: 'Ask me' },
              { value: 'off', label: 'Off' },
            ]}
            onChange={(v) => target.set('autoResume', v as AutoResumeMode)}
          />
        </Section>
      </SetGroup>

      {!serverConnected && (
        <p className="settools__hint">Connect to Conduit to change server settings.</p>
      )}

      <SetGroup title="Accessibility">
        <Section title="Reduce motion" desc="Disable the animated background and other motion">
          <Toggle value={settings.reduceMotion} onChange={(v) => update({ reduceMotion: v })} />
        </Section>
      </SetGroup>

      <LoggingSection settings={settings} update={update} />
      <ResetSection serverConnected={serverConnected} />
    </>
  );
}

const LOG_LEVEL_OPTIONS: { id: LogLevel; label: string }[] = [
  { id: 'off', label: 'Off' },
  { id: 'error', label: 'Error' },
  { id: 'warn', label: 'Warn' },
  { id: 'info', label: 'Info' },
  { id: 'debug', label: 'Debug' },
  { id: 'trace', label: 'Trace' },
];

function LoggingSection({
  settings,
  update,
}: {
  settings: AppSettings;
  update: (p: Partial<AppSettings>) => void;
}) {
  return (
    <SetGroup title="Logging">
      <Section
        title="Enable logging"
        desc="Write a diagnostic log file you can turn on, dial up, and hand over when reporting an issue"
      >
        <Toggle value={settings.logging} onChange={(v) => update({ logging: v })} />
      </Section>
      <Section title="Log level" desc="How much detail is captured — Off silences the log entirely">
        <SelectField
          ariaLabel="Log level"
          value={settings.logLevel}
          disabled={!settings.logging}
          options={LOG_LEVEL_OPTIONS.map((o) => ({ value: o.id, label: o.label }))}
          onChange={(v) => update({ logLevel: v as LogLevel })}
        />
      </Section>
      <Section title="Reveal logs" desc="Open the folder where Conduit's log files are stored">
        <button type="button" className="btn" onClick={() => revealLogs()}>
          Reveal logs
        </button>
      </Section>
      <Section
        title="Copy diagnostics"
        desc="Bundle recent logs + app/OS versions into a file and reveal it for a bug report"
      >
        <button type="button" className="btn" onClick={() => void copyDiagnostics()}>
          Copy diagnostics
        </button>
      </Section>
    </SetGroup>
  );
}

function ResetSection({ serverConnected }: { serverConnected: boolean }) {
  const { resetAll, resetLayout } = useSettings();
  return (
    <SetGroup title="Reset">
      <Section title="Reset layout" desc="Panel positions, widths and sidebar back to defaults">
        <ConfirmButton label="Reset layout" onConfirm={resetLayout} />
      </Section>
      <Section
        title="Reset all settings"
        desc="Everything (theme, fonts, shortcuts, layout…) back to defaults"
      >
        <ConfirmButton label="Reset all" danger disabled={!serverConnected} onConfirm={resetAll} />
      </Section>
      {!serverConnected && (
        <p className="settools__hint">Connect to Conduit to reset server settings.</p>
      )}
    </SetGroup>
  );
}

/** A button that requires a second click to confirm a destructive action. */
function ConfirmButton({
  label,
  onConfirm,
  danger,
  disabled,
}: {
  label: string;
  onConfirm: () => void;
  danger?: boolean;
  disabled?: boolean;
}) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 3000);
    return () => clearTimeout(t);
  }, [armed]);
  return (
    <button
      className={`btn ${armed ? (danger ? 'btn--danger' : 'btn--primary') : ''}`}
      disabled={disabled}
      onClick={() => {
        if (armed) {
          onConfirm();
          setArmed(false);
        } else setArmed(true);
      }}
    >
      {armed ? 'Click again to confirm' : label}
    </button>
  );
}

/* Only reached if the host never delivered `about` (the mock bridge in a browser preview).
   The real value comes from package.json's publish config — see readAboutInfo. */
const GITHUB_URL = 'https://github.com/nima-karami/conduit';

function AboutLink({ href, children }: { href: string; children: React.ReactNode }) {
  const handleClick = (e: React.MouseEvent) => {
    e.preventDefault();
    const handled = openExternal(href);
    // Fallback for the browser preview: open in a new tab.
    if (!handled) window.open(href, '_blank', 'noopener,noreferrer');
  };
  return (
    <a className="about__link" href={href} onClick={handleClick}>
      {children}
    </a>
  );
}

/**
 * The Updates row control. Reflects the full update lifecycle inline (rather than via a
 * transient toast): an idle "Check now" button, a spinner while checking, an "Up to date"
 * confirmation, download progress, and a "Relaunch" action once an update is staged.
 */
function UpdatesControl({
  status,
  onCheck,
  onRelaunch,
  onShowReleaseNotes,
  releaseNotesBtnRef,
}: {
  status: UpdateStatus | null;
  onCheck: () => void;
  onRelaunch: () => void;
  onShowReleaseNotes: () => void;
  releaseNotesBtnRef: RefObject<HTMLButtonElement | null>;
}) {
  const s = status?.status;
  let branch: React.ReactNode;

  if (s === 'ready') {
    branch = (
      <>
        <span className="about__updatestatus about__updatestatus--ready">
          <IconRefreshCw size={13} />v{status?.version ?? '?'} ready
        </span>
        <button
          type="button"
          className="about__checkbtn about__checkbtn--accent"
          onClick={onRelaunch}
        >
          Relaunch
        </button>
      </>
    );
  } else if (s === 'available' || s === 'downloading') {
    branch = (
      <span className="about__updatestatus">
        <IconDownload size={13} />
        {s === 'downloading' ? `Downloading… ${status?.percent ?? 0}%` : 'Update available'}
      </span>
    );
  } else {
    const checking = s === 'checking';
    branch = (
      <>
        {s === 'up-to-date' && (
          <span className="about__updatestatus about__updatestatus--ok">
            <IconCheck size={13} />
            Up to date
          </span>
        )}
        {s === 'error' && status?.command && (
          <span className="about__updatestatus about__updatestatus--err">{status.message}</span>
        )}
        {s === 'error' && status?.command && <code>{status.command}</code>}
        {s === 'error' && !status?.command && (
          <span className="about__updatestatus about__updatestatus--err">Check failed</span>
        )}
        <button type="button" className="about__checkbtn" onClick={onCheck} disabled={checking}>
          {checking ? 'Checking…' : s === 'error' ? 'Retry' : 'Check now'}
        </button>
      </>
    );
  }

  return (
    <div className="about__updatectl">
      {branch}
      <button
        ref={releaseNotesBtnRef}
        type="button"
        className="about__checkbtn"
        onClick={onShowReleaseNotes}
      >
        {CHROME_STR.releaseNotes.tab}
      </button>
    </div>
  );
}

function AboutReleaseNotes({
  installedVersion,
  onBack,
}: {
  installedVersion?: string;
  onBack: () => void;
}) {
  const backRef = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    backRef.current?.focus();
  }, []);

  return (
    <div className="about about--relnotes">
      <div className="about__subhead">
        <button
          ref={backRef}
          type="button"
          className="iconbtn"
          aria-label={CHROME_STR.back}
          onClick={onBack}
        >
          <IconChevron size={15} className="about__backicon" aria-hidden />
        </button>
        <span className="about__subtitle">{CHROME_STR.releaseNotes.tab}</span>
      </div>
      <ReleaseNotesPage installedVersion={installedVersion} />
    </div>
  );
}

function About({
  about,
  updateStatus,
  onCheckUpdate,
  onRelaunch,
  releaseNotesBtnRef,
  onShowReleaseNotes,
}: {
  about?: AboutInfo;
  updateStatus: UpdateStatus | null;
  onCheckUpdate: () => void;
  onRelaunch: () => void;
  releaseNotesBtnRef: RefObject<HTMLButtonElement | null>;
  onShowReleaseNotes: () => void;
}) {
  const repoUrl = about?.repoUrl ?? GITHUB_URL;
  return (
    <div className="about">
      <div className="about__hero">
        <img className="about__logo" src="./icon.png" alt="Conduit logo" />
        <div className="about__herotext">
          <span className="about__name">Conduit</span>
          <span className="about__version">v{about?.version ?? '—'}</span>
        </div>
      </div>

      <p className="about__story">
        Conduit is an agent-orchestration center for the agent era — orchestrate agents, review
        their work, accept it. A code editing, viewing and reviewing home where humans own the
        merge.
      </p>

      <div className="about__rows">
        <div className="about__row">
          <span className="about__rowlabel">Author</span>
          <span className="about__rowval">{about?.author ?? 'Nima Karami'}</span>
        </div>
        <div className="about__row">
          <span className="about__rowlabel">License</span>
          <span className="about__rowval">MIT</span>
        </div>
        <div className="about__row">
          <span className="about__rowlabel">Repository</span>
          <AboutLink href={repoUrl}>{repoUrl.replace(/^https:\/\//, '')}</AboutLink>
        </div>
        <div className="about__row">
          <span className="about__rowlabel">Updates</span>
          <UpdatesControl
            status={updateStatus}
            onCheck={onCheckUpdate}
            onRelaunch={onRelaunch}
            onShowReleaseNotes={onShowReleaseNotes}
            releaseNotesBtnRef={releaseNotesBtnRef}
          />
        </div>
      </div>

      <div className="about__runtimes">
        <span className="about__runtimestitle">Runtime</span>
        <div className="about__runtimegrid">
          <span className="about__rtlabel">Electron</span>
          <span className="about__rtval">{about?.electronVersion ?? '—'}</span>
          <span className="about__rtlabel">Node</span>
          <span className="about__rtval">{about?.nodeVersion ?? '—'}</span>
          <span className="about__rtlabel">Chromium</span>
          <span className="about__rtval">{about?.chromeVersion ?? '—'}</span>
        </div>
      </div>

      <LogTail />
    </div>
  );
}

/**
 * Recent log tail (Slice B): the last lines of the active log, surfaced read-only with a Copy
 * affordance for quick bug reports. The host returns already-redacted content; when logging is
 * off it reports `off` and we show a friendly note instead of an empty block. Refetched on
 * mount (the About tab only renders when open) and via an explicit Refresh.
 */
function LogTail() {
  const [state, setState] = useState<{ off: boolean; tail: string } | null>(null);
  const [copied, setCopied] = useState(false);

  const load = () => {
    void readLogTail(100).then(setState);
  };
  useEffect(() => {
    void readLogTail(100).then(setState);
  }, []);

  const copy = () => {
    if (!state?.tail) return;
    void navigator.clipboard.writeText(state.tail).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <div className="about__runtimes">
      <div className="about__logtailhead">
        <span className="about__runtimestitle">Recent log</span>
        <div className="about__logtailactions">
          <button type="button" className="about__checkbtn" onClick={load}>
            Refresh
          </button>
          <button
            type="button"
            className="about__checkbtn"
            onClick={copy}
            disabled={!state || state.off || !state.tail}
          >
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
      </div>
      {state?.off ? (
        <p className="about__logtailnote">Logging is off — enable it in General → Logging.</p>
      ) : (
        <pre className="about__logtail">{state?.tail || 'No recent log entries.'}</pre>
      )}
    </div>
  );
}
