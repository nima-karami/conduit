import type { LogLevel } from '@conduit/protocol/log-record';
import type { AgentCli } from '@conduit/workspace/conduit-mcp/install-types';
import type {
  ProjectSetupRequest,
  ProjectSetupStatus,
} from '@conduit/workspace/conduit-mcp/setup-types';
import type {
  ConfigOp,
  ConfigResult,
  RemoteSettings,
} from '@conduit/workspace/contracts/machine-config';
import { qualify, split } from '@conduit/workspace/contracts/machine-id';
import type { AutoResumeMode } from '@conduit/workspace/contracts/scheduler';
import type { ServerSettings } from '@conduit/workspace/contracts/server-protocol';
import type { AboutInfo } from '@conduit/workspace/protocol';
import type {
  AppSettings,
  AutoSaveMode,
  ChangesViewMode,
  Density,
  FontSize,
  HtmlDefaultView,
  IconPack,
} from '@conduit/workspace/settings';
import { AUTO_SAVE_MODES } from '@conduit/workspace/settings';
import { themeById } from '@conduit/workspace/themes';
import type { AgentDefinition, Session } from '@conduit/workspace/types';
import { isPreview } from '@conduit/workspace/workbench/changelog';
import type { FileManagerStatus } from '@conduit/workspace/workbench/os-integration/status';
import {
  Fragment,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { AgentSetupGroup, RemoteAgentSetup } from '../agent-setup/agent-setup-group';
import { AGENT_SETUP_STR, type McpTabId } from '../agent-setup/agent-setup-strings';
import { machineSpaceName } from '../agent-setup/machine-mcp-api';
import { McpProjectEntries } from '../agent-setup/mcp-project-entries';
import { type BackHandler, McpSection } from '../agent-setup/mcp-section';
import { useAgentSetup } from '../agent-setup/use-agent-setup';
import { MONO_FONTS, UI_FONTS } from '../appearance/themes';
import {
  browserNotificationState,
  callsOn,
  copyDiagnostics,
  fileManagerIntegration,
  isBrowserShell,
  isDesktop,
  openExternal,
  personAsks,
  readLogTail,
  revealLogs,
  subscribe,
  subscribeBrowserNotifications,
  toggleBrowserNotifications,
} from '../bridge';
import { ConfirmDialog, type ConfirmState } from '../components/confirm-dialog';
import { Segmented } from '../components/segmented';
import { SelectField } from '../components/select-field';
import { Slider } from '../components/slider';
import { ControlHint, ControlName, Toggle } from '../components/toggle';
import { LibraryLink } from '../dashboard/library/settings-link';
import { AUTO_SAVE_COPY } from '../editor/auto-save-copy';
import { IconCheck, IconChevron, IconDownload, IconRefreshCw } from '../icons';
import { LIBRARY_STR } from '../library/library-strings';
import { MCP_STR } from '../messages/conduit-mcp-strings';
import { useSlidingFill } from '../motion/sliding-fill';
import { useSurface } from '../motion/surfaces';
import { onDemandView } from '../on-demand-view';
import { useOverlayEntry } from '../overlays/use-overlay-entry';
import { AccountPage } from '../pages/account';
import { ACCOUNT_STR } from '../pages/account-strings';
import type { ActivityScope } from '../permissions/permissions-activity';
import type { ActivityExceptionSource } from '../permissions/permissions-activity-why';
import type { AssignmentExceptionSeed } from '../permissions/permissions-assignments';
import type { OpenSessionActivity } from '../permissions/session-permissions-details';
import { ReleaseNotesPage } from '../release-notes/release-notes-page';
import { RELEASES_URL, relaunchText, type UpdateStatus } from '../release-notes/update-card';
import { AgentRowPreview } from '../sessions/session-card';
import { NetworkSettings } from '../sharing/network-settings';
import { NETWORK_STR } from '../sharing/sharing-strings';
import { CHROME_STR } from '../shell/chrome-strings';
import { NavigationContext, useDirectory, useNetworkStore } from '../shell/seams';
import { useMarked } from '../shell/use-marked';
import { SettingsHeadSlot } from './head-slot';
import '../shell/dashboard-frame.css';
import { quietPointerFocus } from '../shell/dashboard-pointer-focus';
import './settings-nav.css';
import { IconWorking, Waiting } from '../loading/loading';
import { isMac } from '../shortcuts';
import { ConflictLine } from '../source-control/conflict-line';
import { APPEARANCE_SECTIONS, type AppearanceControlId } from './appearance-sections';
import { AutoSaveDelayField } from './auto-save-delay-field';
import { ColorField } from './color-field';
import { ConfigFileEditor } from './config-file-editor';
import { useSettings } from './settings';
import { SettingsMachinePicker } from './settings-machine-picker';
import { SettingsMachineState } from './settings-machine-state';
import { useSettingsMachine, useSettingsMachines } from './settings-machines';
import {
  type SettingsTarget,
  SettingsTargetProvider,
  useSettingsTarget,
  useSettingsTargetDetail,
} from './settings-target';
import { ShortcutsTab } from './shortcuts-tab';
import { ThemeOptionPickers } from './theme-options';
import '../components/loading-places.css';

export type SettingsTab =
  | 'account'
  | 'network'
  | 'general'
  | 'agents'
  | 'limits'
  | 'mcp'
  | 'appearance'
  | 'shortcuts'
  | 'library'
  | 'about';
type Tab = SettingsTab;

const LocalFolders = onDemandView(
  async () => (await import('../dashboard/library/local-folders')).LocalFolders,
  () => <Waiting kind="rows" label="Loading Library…" room={216} />,
);

const MACHINE_TABS: { id: Tab; label: string }[] = [
  { id: 'general', label: 'General' },
  { id: 'agents', label: 'Agents and launchers' },
  { id: 'limits', label: 'Usage limits' },
  { id: 'mcp', label: MCP_STR.install.tab },
];
const MACHINE_ONLY_TABS: Tab[] = ['agents', 'limits', 'mcp'];

/** The id as `machine` itself knows it, or null when it belongs to another one. */
function idOn(machine: string | null, id: string): string | null {
  const at = split(id);
  return at.machine === machine ? at.id : null;
}
function scopeOn(machine: string | null, scope: ActivityScope): ActivityScope {
  if (scope.sessionId === undefined) return machine === null ? scope : {};
  const sessionId = idOn(machine, scope.sessionId);
  return sessionId === null ? {} : { ...scope, sessionId };
}

export function SettingsPage({
  agents,
  initialTab,
  phone = false,
  initialAboutReleaseNotes = false,
  about,
  initialCli,
  initialMcpTab = 'settings',
  initialAgentKey,
  initialMachineId,
  onOpenSessionActivity,
  onRelaunchPermissionSession,
  navSeq = 0,
  activityScope = {},
  onAddActivityException,
  onClose,
  onPageChange,
  onCheckUpdate,
  onRelaunch,
  updateStatus,
  mac = isMac,
  onSetChangesView,
  signOut,
  serverConnected = true,
  missingServerKeys,
  permissionSessions,
  activityExceptionSeed,
  onActivityExceptionSeedConsumed,
}: {
  agents: AgentDefinition[];
  initialMachineId?: string;
  /** Absent: Settings were asked for as a whole, which on a phone is the section list. */
  initialTab?: Tab;
  /** A phone shows one level at a time. */
  phone?: boolean;
  /** Opens About with the release-notes sub-page (What's new, status bar, About button). */
  initialAboutReleaseNotes?: boolean;
  about?: AboutInfo;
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
  /** `machineId` is the machine whose Activity it was picked in, null for this computer. */
  onAddActivityException?: (source: ActivityExceptionSource, machineId: string | null) => void;
  onClose: () => void;
  /** Told the name of the page shown, for whatever says where the person is; null once closed. */
  onPageChange?: (name: string | null) => void;
  /** The same path as the Changes header toggle, so switching to All unpins (spec D15). */
  onSetChangesView: (view: ChangesViewMode) => void;
  signOut(): void;
  serverConnected?: boolean;
  missingServerKeys?: readonly (keyof ServerSettings)[];
  permissionSessions?: Session[];
  activityExceptionSeed?: AssignmentExceptionSeed | null;
  onActivityExceptionSeedConsumed?: () => void;
  onCheckUpdate?: () => void;
  onRelaunch?: () => void;
  updateStatus?: UpdateStatus | null;
  /** Injected by tests and stories, which run on any platform. */
  mac?: boolean;
}) {
  const { settings, update } = useSettings();
  const [requestedTab, setTab] = useState<Tab>(
    initialAboutReleaseNotes ? 'about' : (initialTab ?? 'general'),
  );
  const [atList, setAtList] = useState(initialTab === undefined && !initialAboutReleaseNotes);
  const listShown = phone && atList;
  const machines = useSettingsMachines();
  const navigation = useContext(NavigationContext);
  // Signed in, a browser has no computer of its own to open on.
  const [pickedId, setPickedId] = useState<string | null>(
    () =>
      initialMachineId ??
      (isBrowserShell()
        ? machines.find((machine) => machine.state === 'up')?.machineId
        : undefined) ??
      null,
  );
  const picked = useSettingsMachine(pickedId);
  const signedIn = useDirectory() !== null;
  const store = useNetworkStore();
  const signedOut = useSyncExternalStore(store.subscribe, store.status) === 'signed-out';
  const tab =
    (isBrowserShell() && !picked && MACHINE_ONLY_TABS.includes(requestedTab)) ||
    ((requestedTab === 'account' || requestedTab === 'network') && !signedIn)
      ? 'general'
      : requestedTab;
  // The picker changes what these sections show; the others belong to the person or this window.
  const remote = picked && MACHINE_TABS.some(({ id }) => id === tab) ? picked : null;
  const dirtyDraft = useRef(false);
  const [nothingToLose, setNothingToLose] = useState(true);
  const draftEdited = useCallback((dirty: boolean) => {
    dirtyDraft.current = dirty;
    setNothingToLose(!dirty);
  }, []);
  const [leaveDialog, setLeaveDialog] = useState<ConfirmState | null>(null);
  const navigate = useCallback((action: () => void) => {
    if (!dirtyDraft.current) {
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
  function openMcpTab(next: McpTabId) {
    if (next !== mcpTab) navigate(() => setMcpTab(next));
  }
  function selectMachine(id: string | null) {
    if ((picked?.machineId ?? null) === id) return;
    navigate(() => {
      if (id) personAsks(id);
      setPickedId(id);
      setAboutReleaseNotes(false);
      setTab(tab);
    });
  }

  const agentSetup = useAgentSetup(!isBrowserShell() && serverConnected, tab === 'mcp');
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
  // The same ids as the side list and the page under them, so those turn into these. A phone is one
  // surface already.
  const listRef = useRef<HTMLElement>(null);
  const mainRef = useRef<HTMLDivElement>(null);
  useSurface(listRef, phone ? null : { id: 'left', layer: 'page', home: 'main' });
  useSurface(
    mainRef,
    phone
      ? null
      : { id: 'main', layer: 'page', shows: `settings:${tab}:${remote?.machineId ?? ''}` },
  );
  useSlidingFill(listRef, '.settings__navitem--active');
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
    initialMachineId,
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
      setPickedId((current) => next.initialMachineId ?? (isBrowserShell() ? current : null));
      setTab(next.initialAboutReleaseNotes ? 'about' : (next.initialTab ?? 'general'));
      setAtList(next.initialTab === undefined && !next.initialAboutReleaseNotes);
      setAboutReleaseNotes(next.initialAboutReleaseNotes);
      setMcpTab(next.initialMcpTab);
      setAgentKey(next.initialAgentKey);
      setFocusCli(next.initialCli);
    });
  }, [navSeq, navigate]);

  const shownMachine = picked?.machineId ?? null;
  const shownSessions = useMemo(
    () =>
      (permissionSessions ?? []).flatMap((session) => {
        const id = idOn(shownMachine, session.id);
        return id === null ? [] : [{ ...session, id }];
      }),
    [permissionSessions, shownMachine],
  );
  const shownScope = useMemo(
    () => scopeOn(shownMachine, activityScope),
    [activityScope, shownMachine],
  );
  const shownSeed = useMemo(() => {
    const sessionId = activityExceptionSeed && idOn(shownMachine, activityExceptionSeed.sessionId);
    return sessionId ? { ...activityExceptionSeed, sessionId } : null;
  }, [activityExceptionSeed, shownMachine]);

  const TAB_LABELS: { id: Tab; label: string }[] = [
    ...(signedIn
      ? [
          { id: 'account' as const, label: ACCOUNT_STR.title },
          { id: 'network' as const, label: NETWORK_STR.title },
        ]
      : []),
    ...(isBrowserShell() && !picked ? MACHINE_TABS.slice(0, 1) : MACHINE_TABS),
    { id: 'library', label: LIBRARY_STR.title },
    { id: 'appearance', label: 'Appearance' },
    { id: 'shortcuts', label: 'Shortcuts' },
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

  const nestedBack = useRef<BackHandler | null>(null);
  const registerBack = useCallback((handler: BackHandler | null) => {
    nestedBack.current = handler;
  }, []);
  const onEscape = () => {
    if (nestedBack.current?.()) return;
    if (aboutReleaseNotes) leaveReleaseNotes();
    else if (phone && !atList) setAtList(true);
    else navigate(onClose);
  };
  useOverlayEntry('modal', onEscape, true);

  const backRef = useRef<HTMLButtonElement>(null);
  const pageRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (pageRef.current?.contains(document.activeElement)) return;
    backRef.current?.focus();
  }, []);
  const upRef = useRef<HTMLButtonElement>(null);
  const activeRef = useRef<HTMLButtonElement>(null);
  // The level that was left takes the focus with it, so the one shown takes it over.
  useLayoutEffect(() => {
    if (!phone) return;
    if (listShown) (activeRef.current ?? backRef.current)?.focus();
    else upRef.current?.focus();
  }, [phone, listShown]);

  const [headSlot, setHeadSlot] = useState<HTMLElement | null>(null);
  const pageName = TAB_LABELS.find(({ id }) => id === tab)?.label ?? null;
  useLayoutEffect(() => {
    onPageChange?.(pageName);
    return () => onPageChange?.(null);
  }, [pageName, onPageChange]);

  useMarked(pageRef, '.shell', 'data-settings');

  return (
    <div
      ref={pageRef}
      className="settings-page"
      role="region"
      aria-label="Settings"
      data-phone={phone || undefined}
      {...quietPointerFocus}
    >
      <div className="settings__body">
        <nav ref={listRef} className="settings__nav" hidden={phone && !atList}>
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
            machines={picked?.state === 'revoked' ? [...machines, picked] : machines}
            value={picked?.machineId ?? null}
            onChange={selectMachine}
          />
          {TAB_LABELS.map(({ id, label }) => (
            <Fragment key={id}>
              <button
                ref={tab === id ? activeRef : undefined}
                // In a list that stands alone nothing is chosen.
                className={`settings__navitem ${tab === id && !phone ? 'settings__navitem--active' : ''}`}
                onClick={() => {
                  if (tab === id) return setAtList(false);
                  navigate(() => {
                    setAboutReleaseNotes(false);
                    setTab(id);
                    setAtList(false);
                  });
                }}
              >
                {label}
                {id === 'mcp' &&
                  agentSetup.status?.attention.some(({ item }) => item !== 'skill') && (
                    <>
                      <span className="agent-setup-dot" aria-hidden="true" />
                      <span className="sr-only">{AGENT_SETUP_STR.attention}</span>
                    </>
                  )}
              </button>
              {id === 'network' && <div className="settings__navsep" />}
            </Fragment>
          ))}
        </nav>

        {phone && !atList && (
          <button
            ref={upRef}
            type="button"
            className="iconbtn iconbtn--rot settings-page__up"
            title={CHROME_STR.settingsSections}
            aria-label={CHROME_STR.settingsSections}
            onClick={() => setAtList(true)}
          >
            <IconChevron size={16} />
          </button>
        )}
        <div ref={mainRef} className="settings__main" hidden={listShown}>
          {/* MCP and another machine's settings bring their own titles. */}
          {!remote && tab !== 'mcp' && (
            <header className="settings__head">
              <h1 className="settings__title">{pageName}</h1>
              <div ref={setHeadSlot} className="settings__headactions" />
            </header>
          )}
          <div
            ref={paneRef}
            data-tab={tab}
            className={`settings__pane${aboutReleaseNotes ? ' settings__pane--relnotes' : ''}${tab === 'mcp' ? ' settings__pane--mcp' : ''}${tab === 'library' && signedOut ? ' settings__pane--library' : ''}`}
          >
            <SettingsTargetProvider machineId={remote?.machineId ?? null} loadMcp={tab === 'mcp'}>
              {remote ? (
                <RemoteSettingsPage
                  tab={tab}
                  mcpTab={mcpTab}
                  onMcpTabChange={openMcpTab}
                  registerBack={registerBack}
                  onDraftDirty={draftEdited}
                  sessions={shownSessions}
                  activityScope={shownScope}
                  exceptionSeed={shownSeed}
                  onExceptionSeedConsumed={onActivityExceptionSeedConsumed}
                  focusedAgentKey={agentKey}
                  onFocusAgentSpent={spendAgentKey}
                  focusCli={focusCli}
                  onFocusCliSpent={spendFocusCli}
                  onOpenSessionActivity={onOpenSessionActivity}
                  onRelaunchPermissionSession={onRelaunchPermissionSession}
                  onAddActivityException={onAddActivityException}
                  onOpenMachine={() => {
                    onClose();
                    navigation?.go({
                      view: 'dashboard',
                      section: 'machines',
                      machine: remote.machineId,
                    });
                  }}
                />
              ) : (
                <>
                  <SettingsHeadSlot value={headSlot}>
                    {tab === 'account' && <AccountPage signOut={signOut} />}
                    {tab === 'network' && <NetworkSettings />}
                  </SettingsHeadSlot>
                  {tab === 'appearance' && <Appearance settings={settings} update={update} />}
                  {tab === 'general' && (
                    <General
                      settings={settings}
                      update={update}
                      agents={agents}
                      onSetChangesView={onSetChangesView}
                      serverConnected={serverConnected}
                      defaultAgentMissing={missingServerKeys?.includes('defaultAgentId') ?? false}
                      mac={mac}
                    />
                  )}
                  {(tab === 'agents' || tab === 'limits') && (
                    <ThisComputerFiles tab={tab} onDraftDirty={draftEdited} />
                  )}
                  {tab === 'mcp' && (
                    <McpSection
                      tab={mcpTab}
                      onTabChange={openMcpTab}
                      onDirtyChange={draftEdited}
                      onOpenLibrary={() =>
                        navigate(() => {
                          if (signedOut) return setTab('library');
                          onClose();
                          navigation?.go({ view: 'dashboard', section: 'library' });
                        })
                      }
                      settings={
                        <McpTab
                          agentSetup={agentSetup}
                          focusCli={focusCli}
                          onFocusCliSpent={spendFocusCli}
                          serverConnected={serverConnected}
                        />
                      }
                      serverConnected={serverConnected}
                      sessions={shownSessions}
                      exceptionSeed={shownSeed}
                      onExceptionSeedConsumed={onActivityExceptionSeedConsumed}
                      focusedAgentKey={agentKey}
                      onFocusAgentSpent={spendAgentKey}
                      onOpenSessionActivity={onOpenSessionActivity}
                      onRelaunchPermissionSession={onRelaunchPermissionSession}
                      activityScope={shownScope}
                      onAddActivityException={(source) => onAddActivityException?.(source, null)}
                      registerBack={registerBack}
                    />
                  )}
                  {tab === 'library' &&
                    (signedOut ? (
                      <LocalFolders registerBack={registerBack} titled={false} />
                    ) : (
                      <LibraryLink onClose={onClose} />
                    ))}
                  {tab === 'shortcuts' && <ShortcutsTab settings={settings} update={update} />}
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
      </div>
      {leaveDialog && (
        // A draft can still be on its way to the disk when the person leaves.
        <ConfirmDialog
          state={leaveDialog}
          moot={nothingToLose}
          onClose={() => setLeaveDialog(null)}
        />
      )}
    </div>
  );
}

type LauncherView = Extract<ConfigResult, { op: 'launchers' }>;
type RemoteKey = keyof RemoteSettings;

function useLaunchers(
  send: SettingsTarget['config'],
  machineId: string | null,
  live: boolean,
  wanted: boolean,
) {
  const config = useRef(send);
  config.current = send;
  const [launchers, setLaunchers] = useState<LauncherView>();
  const [launcherError, setLauncherError] = useState<{ op: ConfigOp; message: string }>();
  const [busy, setBusy] = useState(false);
  const [commandLine, setCommandLine] = useState('');
  const [launcherLabel, setLauncherLabel] = useState('');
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
  useEffect(() => {
    if (!wanted) return;
    void load({ op: 'launchers.get' });
    return subscribe((event, from) => {
      if (
        event.type === 'config:changed' &&
        from === machineId &&
        event.revs.launchers &&
        !launcherBusy.current
      ) {
        void load({ op: 'launchers.get' });
      }
    });
  }, [wanted, load, machineId]);
  function change(op: ConfigOp) {
    if (!live || busy) return;
    launcherBusy.current = true;
    setBusy(true);
    void load(op);
  }
  return {
    launchers,
    error: launcherError,
    busy,
    change,
    commandLine,
    setCommandLine,
    launcherLabel,
    setLauncherLabel,
  };
}

function Launchers({ state, live }: { state: ReturnType<typeof useLaunchers>; live: boolean }) {
  const {
    launchers,
    busy,
    change: changeLauncher,
    commandLine,
    setCommandLine,
    launcherLabel,
    setLauncherLabel,
  } = state;
  return (
    <SetGroup title="Launchers">
      {launchers?.launchers.map(({ id, kind }) => (
        <Section key={id} title={launchers.agents.find((agent) => agent.id === id)?.label ?? id}>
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
  );
}

function LauncherProblem({
  machine,
  error,
  retry,
}: {
  machine: string | null;
  error: { op: ConfigOp; message: string };
  retry(op: ConfigOp): void;
}) {
  return (
    <ConflictLine
      machine={machine}
      state={{
        kind:
          error.op.op === 'launchers.get' || error.op.op === 'launchers.rescan'
            ? 'unread'
            : 'unsaved',
        message: error.message,
        onTryAgain: () => retry(error.op),
      }}
    />
  );
}

function ThisComputerFiles({
  tab,
  onDraftDirty,
}: {
  tab: 'agents' | 'limits';
  onDraftDirty(dirty: boolean): void;
}) {
  const target = useSettingsTarget();
  const launcherState = useLaunchers(target.config, null, true, tab === 'agents');
  return (
    <div className="settings-machine-page">
      <ConfigFileEditor key={tab} file={tab} target={target} onDirtyChange={onDraftDirty} />
      {tab === 'agents' && <Launchers state={launcherState} live />}
      {tab === 'agents' && launcherState.error && (
        <LauncherProblem machine={null} error={launcherState.error} retry={launcherState.change} />
      )}
    </div>
  );
}

function RemoteSettingsPage({
  tab,
  mcpTab,
  onMcpTabChange,
  registerBack,
  onDraftDirty,
  sessions: openSessions,
  activityScope,
  exceptionSeed,
  onExceptionSeedConsumed,
  focusedAgentKey,
  onFocusAgentSpent,
  focusCli,
  onFocusCliSpent,
  onOpenSessionActivity,
  onRelaunchPermissionSession,
  onAddActivityException,
  onOpenMachine,
}: {
  /** Those of this machine, with the ids it uses itself. */
  sessions: Session[];
  activityScope: ActivityScope;
  exceptionSeed: AssignmentExceptionSeed | null;
  onExceptionSeedConsumed?(): void;
  focusedAgentKey?: string;
  onFocusAgentSpent(): void;
  focusCli?: AgentCli;
  onFocusCliSpent(): void;
  onOpenSessionActivity?: OpenSessionActivity;
  onRelaunchPermissionSession?(sessionId: string, generation: number | null): Promise<void>;
  onAddActivityException?(source: ActivityExceptionSource, machineId: string): void;
  tab: Tab;
  mcpTab: McpTabId;
  onMcpTabChange(tab: McpTabId): void;
  registerBack(handler: BackHandler | null): void;
  onDraftDirty(dirty: boolean): void;
  onOpenMachine(): void;
}) {
  const target = useSettingsTarget();
  const { hasValues, sessionRules, rulesProblem, reloadRules } = useSettingsTargetDetail();
  const { thisMachine } = useNetworkStore();
  const sessions = useDirectory()?.sessions ?? [];
  const { machine, state } = target;
  const config = useRef(target.config);
  config.current = target.config;
  const live = machine?.state === 'up' || machine?.state === 'degraded';
  const machineId = machine?.machineId;
  const canLoadLaunchers = live && (state.kind === 'ready' || state.kind === 'readonly');
  const launcherState = useLaunchers(
    target.config,
    machineId ?? null,
    live,
    machineId !== undefined && canLoadLaunchers && (tab === 'general' || tab === 'agents'),
  );
  const { launchers, error: launcherError, change: changeLauncher } = launcherState;
  const gone = machine?.state === 'revoked';
  const [opened, setOpened] = useState(!gone);
  if (!gone && !opened) setOpened(true);
  const controls = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    if (gone && controls.current?.contains(document.activeElement)) title.current?.focus();
  }, [gone]);
  if (!machine) return null;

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
  const head = (
    <>
      <h1 ref={title} tabIndex={-1}>
        {heading} on {machine.name}
      </h1>
      <SettingsMachineState target={target} onOpenMachine={onOpenMachine} />
    </>
  );
  // A machine can be out of the directory for a moment, so what was typed for it waits out of sight.
  const page = (
    <div
      ref={controls}
      hidden={gone}
      className={
        tab === 'mcp' && !gone
          ? 'settings-machine-page settings-machine-page--mcp'
          : 'settings-machine-page'
      }
    >
      {!gone && head}
      {tab === 'mcp' && (
        <McpSection
          tab={state.kind === 'old' && mcpTab === 'activity' ? 'agents' : mcpTab}
          mcp={target.mcp}
          machineId={machine.machineId}
          machineName={machine.name}
          policyProblem={rulesProblem}
          onReloadPolicy={reloadRules}
          onDirtyChange={onDraftDirty}
          onTabChange={onMcpTabChange}
          serverConnected
          activityAvailable={state.kind !== 'old'}
          sessions={openSessions}
          // Before its rules are here no session could take the exception, and the seed would be lost.
          exceptionSeed={state.kind === 'ready' && sessionRules ? exceptionSeed : null}
          onExceptionSeedConsumed={onExceptionSeedConsumed}
          focusedAgentKey={focusedAgentKey}
          onFocusAgentSpent={onFocusAgentSpent}
          onOpenSessionActivity={
            onOpenSessionActivity &&
            ((id, item) => onOpenSessionActivity(qualify(machine.machineId, id), item))
          }
          onRelaunchPermissionSession={
            onRelaunchPermissionSession &&
            ((id, generation) =>
              onRelaunchPermissionSession(qualify(machine.machineId, id), generation))
          }
          onAddActivityException={
            onAddActivityException &&
            ((source) => onAddActivityException(source, machine.machineId))
          }
          sessionRulesWritable={state.kind === 'ready'}
          sessionLabels={Object.fromEntries(
            sessions
              .filter((entry) => entry.machine === machine.machineId)
              .map(({ session, title }) => [session, title]),
          )}
          controllers={(sessionRules?.controllers ?? []).map((controller) =>
            controller.machineId === thisMachine
              ? { ...controller, name: 'This machine' }
              : controller,
          )}
          spaceName={(id) => machineSpaceName(machine.name, sessionRules?.spaces ?? [], id)}
          activityMachines={(sessionRules?.controllers ?? []).map((controller) => ({
            id: controller.machineId,
            name: controller.name,
          }))}
          activityScope={activityScope}
          registerBack={registerBack}
          settings={
            state.kind !== 'old' && (
              <>
                {hasValues && (
                  <SetGroup title={MCP_STR.settingsTitle}>
                    <Section title={MCP_STR.settingsToggle} hint={MCP_STR.settingsDesc}>
                      {toggle('conduitMcp', MCP_STR.settingsToggle)}
                    </Section>
                    {!values.conduitMcp && (
                      <p className="settools__hint">{MCP_STR.install.masterOffHint}</p>
                    )}
                  </SetGroup>
                )}
                {!gone && (
                  <RemoteAgentSetup
                    machineId={machine.machineId}
                    config={target.config}
                    connected={state.kind === 'ready'}
                    focusCli={focusCli}
                    spendFocus={onFocusCliSpent}
                  />
                )}
                {state.kind === 'ready' && (
                  <ProjectEntries key={machine.machineId} machineId={machine.machineId} />
                )}
              </>
            )
          }
        />
      )}
      {state.kind !== 'old' && tab === 'general' && hasValues && (
        <>
          <div className="settcol">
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
          </div>
          <div className="settcol">
            <SetGroup title="Workspace">
              <Section title="Track live working directory">
                {toggle('trackCwd', 'Track live working directory')}
              </Section>
              <Section title="Machine name">
                <RemoteMachineName onDirtyChange={onDraftDirty} />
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
                      { value: 'on', label: 'Schedule it' },
                      { value: 'ask', label: 'Ask me' },
                      { value: 'off', label: 'Off' },
                    ]}
                    onChange={(value) => target.set('autoResume', value as AutoResumeMode)}
                  />
                  <SettingFeedback
                    field="autoResume"
                    current={
                      values.autoResume === 'on'
                        ? 'Schedule it'
                        : values.autoResume === 'ask'
                          ? 'Ask me'
                          : 'Off'
                    }
                  />
                </div>
              </Section>
            </SetGroup>
          </div>
        </>
      )}
      {showFile && (
        <ConfigFileEditor
          key={tab}
          file={tab === 'agents' ? 'agents' : 'limits'}
          target={target}
          onDirtyChange={onDraftDirty}
        />
      )}
      {state.kind !== 'old' && tab === 'agents' && <Launchers state={launcherState} live={live} />}
      {(tab === 'agents' || tab === 'general') && launcherError && (
        <LauncherProblem machine={machine.name} error={launcherError} retry={changeLauncher} />
      )}
    </div>
  );
  return (
    <>
      {gone && <div className="settings-machine-page">{head}</div>}
      {opened && page}
    </>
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
      <span role="status" className="settools__hint drop-line">
        <IconWorking size={12} />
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

function Section({
  title,
  hint,
  status,
  children,
  controlClassName,
  id,
}: {
  title: string;
  /** What the title can't say. A tooltip, and read out with the control; never a line. */
  hint?: string;
  /** What is going wrong or has changed, which is shown. */
  status?: React.ReactNode;
  id?: string;
  children: React.ReactNode;
  controlClassName?: string;
}) {
  const ownId = useId();
  const titleId = id ?? ownId;
  return (
    <section className="set">
      <div className="set__label">
        <span id={titleId} className="set__title" title={hint}>
          {title}
        </span>
        {hint && (
          <span id={`${titleId}-hint`} className="sr-only">
            {hint}
          </span>
        )}
        {status && (
          <span id={`${titleId}-status`} className="set__desc">
            {status}
          </span>
        )}
      </div>
      <div className={`set__control${controlClassName ? ` ${controlClassName}` : ''}`}>
        <ControlName.Provider value={titleId}>
          <ControlHint.Provider value={hint ? `${titleId}-hint` : undefined}>
            {children}
          </ControlHint.Provider>
        </ControlName.Provider>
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

/**
 * Four settings are seeded from the theme (both fonts, the code surface, the icon pack) and
 * follow it until the user picks one. Nothing on screen said so, which made the stickiness
 * look like a bug the first time a theme switch left a font alone. This is that state, and
 * the way back: "Reset to theme" hands the axis back to the theme in one click.
 */
function PinNote({ pinned, onFollow }: { pinned: boolean; onFollow: () => void }) {
  if (!pinned) return null;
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
  const themeDef = themeById(settings.theme);

  // Routes a control id into its section; the controls keep their own labels/bindings.
  const renderControl = (id: AppearanceControlId): React.ReactNode => {
    switch (id) {
      case 'theme': {
        // A theme with one pick is named by it.
        const only = themeDef.options.length === 1;
        return (
          <Section key={id} title={only ? themeDef.options[0].label : 'Theme'}>
            <ThemeOptionPickers
              theme={themeDef}
              stored={settings.themeOptions}
              labelled={!only}
              onChange={(themeOptions) => update({ themeOptions })}
            />
          </Section>
        );
      }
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
          <Section key={id} title="Monospace font">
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
          <Section key={id} title="Interface font size">
            <Segmented<FontSize>
              label="Interface font size"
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
          <Section key={id} title="Density">
            <Segmented<Density>
              label="Density"
              value={settings.density}
              options={[
                { id: 'comfortable', label: 'Comfortable' },
                { id: 'compact', label: 'Compact' },
              ]}
              onChange={(v) => update({ density: v })}
            />
          </Section>
        );
      case 'wordWrap':
        return (
          <Section key={id} title="Word wrap" hint="Alt+Z in the editor">
            <Toggle value={settings.wordWrap} onChange={(v) => update({ wordWrap: v })} />
          </Section>
        );
      case 'editorMinimap':
        return (
          <Section key={id} title="Minimap">
            <Toggle value={settings.editorMinimap} onChange={(v) => update({ editorMinimap: v })} />
          </Section>
        );
      case 'editorChangeMarkers':
        return (
          <Section
            key={id}
            title="Change markers"
            hint="Marks lines that differ from HEAD in the gutter, ruler and minimap"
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
            <Section title={AUTO_SAVE_COPY.settingLabel} hint={AUTO_SAVE_COPY.settingDesc}>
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
          <Section key={id} title="HTML files open as">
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
          <Section key={id} title="Code surface" hint="Tint behind editor and diff bodies">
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
          <Section key={id} title="Code opacity" hint="Lower lets the panel show through">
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
          <Section key={id} title="File icons">
            <Segmented<IconPack>
              label="File icons"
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
      <SetGroup title="Motion">
        <Section title="Animations">
          <Toggle
            value={settings.animationsEnabled}
            onChange={(v) => update({ animationsEnabled: v })}
          />
        </Section>
        <Section title="Reduce motion">
          <Toggle
            value={settings.reduceMotion}
            disabled={!settings.animationsEnabled}
            onChange={(v) => update({ reduceMotion: v })}
          />
        </Section>
      </SetGroup>
    </>
  );
}

/** The agent row has no configurable fields any more (spec §6); this shows what one looks like. */
function AgentRowSection() {
  return (
    <section className="set set--col">
      <div className="set__label">
        <span className="set__title">Agent row</span>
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

function ProjectEntries({ machineId }: { machineId: string | null }) {
  const [projects, setProjects] = useState<ProjectSetupStatus[]>([]);
  const [dialog, setDialog] = useState<ConfirmState | null>(null);
  const [error, setError] = useState('');
  const seq = useRef(0);
  const config = useCallback(async (op: ConfigOp) => callsOn(machineId).config(op), [machineId]);
  const refresh = useCallback(async () => {
    const id = ++seq.current;
    try {
      const reply = await config({ op: 'projectSetup.get' });
      if (id === seq.current)
        setProjects(reply.ok && reply.result.op === 'projectSetup' ? reply.result.projects : []);
    } catch {
      if (id === seq.current) setError(AGENT_SETUP_STR.failed);
    }
  }, [config]);
  useEffect(() => {
    void refresh();
    const off = subscribe((event, from) => {
      if (event.type === 'config:changed' && from === machineId && event.revs.setup) void refresh();
    });
    return () => {
      seq.current++;
      off();
    };
  }, [machineId, refresh]);

  const review = async (request: ProjectSetupRequest) => {
    setError('');
    try {
      const reply = await config({ op: 'projectSetup.plan', request });
      if (!reply.ok || reply.result.op !== 'projectSetupPlan') {
        setError(reply.ok ? AGENT_SETUP_STR.failed : reply.message);
        void refresh();
        return null;
      }
      const { id, file, permission } = reply.result.plan;
      const remove = request.action === 'remove';
      const label = remove ? MCP_STR.install.remove : MCP_STR.install.installProject;
      const yes = await new Promise<boolean>((resolve) =>
        setDialog({
          title: label,
          message: '',
          files: [
            { path: file },
            ...(permission ? [{ lead: AGENT_SETUP_STR.allows, path: permission.path }] : []),
            ...(permission?.backupPath
              ? [{ lead: AGENT_SETUP_STR.backupLead, path: permission.backupPath }]
              : []),
          ],
          confirmLabel: label,
          danger: remove,
          focusCancel: true,
          onConfirm: () => resolve(true),
          onCancel: () => resolve(false),
        }),
      );
      if (!yes) return null;
      const applied = await config({ op: 'projectSetup.apply', planId: id });
      void refresh();
      if (!applied.ok || applied.result.op !== 'projectSetupApplied') {
        setError(applied.ok ? AGENT_SETUP_STR.failed : applied.message);
        return null;
      }
      const result = applied.result.result;
      if (result.ok && result.permissionErrorCode && permission)
        setError(MCP_STR.install.actionFailed(permission.path, result.permissionErrorCode));
      return result;
    } catch {
      setError(AGENT_SETUP_STR.failed);
      return null;
    }
  };
  return (
    <>
      {projects.map((project) => (
        <section key={project.path} className="setgroup" aria-label={project.path}>
          <div className="setgroup__body">
            <McpProjectEntries projectPath={project.path} status={project} onAct={review} />
          </div>
        </section>
      ))}
      {error && <p role="alert">{error}</p>}
      {dialog && <ConfirmDialog state={dialog} onClose={() => setDialog(null)} />}
    </>
  );
}

function McpTab({
  agentSetup,
  focusCli,
  onFocusCliSpent,
  serverConnected,
}: {
  agentSetup: ReturnType<typeof useAgentSetup>;
  focusCli?: AgentCli;
  onFocusCliSpent: () => void;
  serverConnected: boolean;
}) {
  const S = MCP_STR.install;
  const target = useSettingsTarget();
  return (
    <>
      <SetGroup title={MCP_STR.settingsTitle}>
        <Section
          title={MCP_STR.settingsToggle}
          hint={`${MCP_STR.settingsDesc} ${S.messagingNotices}`}
        >
          <Toggle
            value={target.values.conduitMcp}
            disabled={!serverConnected}
            onChange={(v) => target.set('conduitMcp', v)}
          />
        </Section>
        {!serverConnected && (
          <p className="settools__hint">Connect to Conduit to change these settings.</p>
        )}
        {!target.values.conduitMcp && <p className="settools__hint">{S.masterOffHint}</p>}
      </SetGroup>

      <AgentSetupGroup
        setup={agentSetup}
        connected={serverConnected}
        focusCli={focusCli}
        spendFocus={onFocusCliSpent}
      />
      {serverConnected && <ProjectEntries machineId={null} />}
      <SetupSuggestions />
    </>
  );
}

function SetupSuggestions() {
  const { settings, update } = useSettings();
  const S = MCP_STR.install;
  return (
    <SetGroup title={S.suggestTitle}>
      <Section title={S.suggestToggle} hint={S.suggestDesc}>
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
  const notice =
    status?.notice === 'missing-nautilus' ? (
      <>
        GNOME Files needs python3-nautilus. <code>sudo apt install python3-nautilus</code>
      </>
    ) : status?.notice === 'restart-files' ? (
      'Restart Files to see it'
    ) : undefined;
  return (
    <Section id={id} title="Open in Conduit from the file manager" status={error || notice}>
      <Toggle
        value={status?.enabled ?? false}
        disabled={busy || !status}
        labelledBy={id}
        describedBy={error || notice ? `${id}-status` : undefined}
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
  mac,
}: {
  settings: AppSettings;
  update: (p: Partial<AppSettings>) => void;
  agents: AgentDefinition[];
  onSetChangesView: (view: ChangesViewMode) => void;
  serverConnected: boolean;
  defaultAgentMissing: boolean;
  mac: boolean;
}) {
  const target = useSettingsTarget();
  const notification = useSyncExternalStore(
    subscribeBrowserNotifications,
    browserNotificationState,
  );
  return (
    <>
      <div className="settcol">
        <SetGroup title="Sessions">
          {!isBrowserShell() && (
            <Section
              title="Default terminal"
              hint="Used when a folder has no remembered shell"
              status={
                defaultAgentMissing
                  ? 'Conduit’s background server is older. Restart it to change this.'
                  : undefined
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
          )}
          {isDesktop && (
            <Section title="Ask how to open files and folders from the OS">
              <Toggle
                value={settings.askOsOpen}
                onChange={(v) => update({ askOsOpen: v })}
                ariaLabel="Ask how to open files and folders from the OS"
              />
            </Section>
          )}
          {!isBrowserShell() && (
            <>
              <Section title="Restore sessions on launch">
                <Toggle
                  value={target.values.restoreSessions}
                  disabled={!serverConnected}
                  onChange={(v) => target.set('restoreSessions', v)}
                />
              </Section>
              <Section
                title="Relaunch unfinished sessions on startup"
                hint="Re-runs each session's command when the app opens. Turn on only if that is safe."
              >
                <Toggle
                  value={target.values.autoRelaunchStale}
                  disabled={!serverConnected}
                  onChange={(v) => target.set('autoRelaunchStale', v)}
                />
              </Section>
            </>
          )}
          <Section title="Auto-switch to new session">
            <Toggle
              value={settings.autoSwitchSession}
              onChange={(v) => update({ autoSwitchSession: v })}
            />
          </Section>
          <Section title="Confirm before closing a running session">
            <Toggle
              value={settings.confirmCloseRunning}
              onChange={(v) => update({ confirmCloseRunning: v })}
            />
          </Section>
        </SetGroup>

        <SetGroup title="Notifications">
          <Section
            title="OS notifications when a background session finishes"
            hint={CHROME_STR.settings.osAttention(mac)}
            status={
              notification !== undefined && (
                <span className="set__notification-status" role="status">
                  {notification === 'blocked' ? CHROME_STR.settings.notificationsBlocked : ''}
                </span>
              )
            }
          >
            <Toggle
              value={notification === undefined ? settings.osAttention : notification === 'on'}
              onChange={(v) =>
                notification === undefined
                  ? update({ osAttention: v })
                  : void toggleBrowserNotifications()
              }
            />
          </Section>
          {!isBrowserShell() && mac && (
            <Section
              title={CHROME_STR.settings.menuBarIcon}
              hint={CHROME_STR.settings.menuBarIconDesc}
            >
              <Toggle
                value={settings.menuBarIcon}
                onChange={(v) => update({ menuBarIcon: v })}
                ariaLabel={CHROME_STR.settings.menuBarIcon}
              />
            </Section>
          )}
          {!isBrowserShell() && (
            <Section
              title="Resume automatically after a usage limit"
              hint="When a session names a reset time, a Continue is scheduled for just after it. Ask me asks first."
            >
              <SelectField
                ariaLabel="Resume automatically after a usage limit"
                value={target.values.autoResume}
                disabled={!serverConnected}
                options={[
                  { value: 'on', label: 'Schedule it' },
                  { value: 'ask', label: 'Ask me' },
                  { value: 'off', label: 'Off' },
                ]}
                onChange={(v) => target.set('autoResume', v as AutoResumeMode)}
              />
            </Section>
          )}
        </SetGroup>

        {!serverConnected && (
          <p className="settools__hint">Connect to Conduit to change server settings.</p>
        )}
      </div>
      <div className="settcol">
        <SetGroup title="Workspace">
          {!isBrowserShell() && <FileManagerSetting />}
          {!isBrowserShell() && (
            <Section
              title="Track live working directory"
              hint="Files and Changes follow the directory the terminal reports (OSC escape sequences)"
            >
              <Toggle
                value={target.values.trackCwd}
                disabled={!serverConnected}
                onChange={(v) => target.set('trackCwd', v)}
              />
            </Section>
          )}
          <Section title="Changes view">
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

        {isBrowserShell() && <SetupSuggestions />}

        {isDesktop && <LoggingSection settings={settings} update={update} />}
        <ResetSection serverConnected={serverConnected} />
      </div>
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
      <Section title="Enable logging" hint="A diagnostic file to hand over when reporting an issue">
        <Toggle value={settings.logging} onChange={(v) => update({ logging: v })} />
      </Section>
      <Section title="Log level">
        <SelectField
          ariaLabel="Log level"
          value={settings.logLevel}
          disabled={!settings.logging}
          options={LOG_LEVEL_OPTIONS.map((o) => ({ value: o.id, label: o.label }))}
          onChange={(v) => update({ logLevel: v as LogLevel })}
        />
      </Section>
      <Section title="Reveal logs">
        <button type="button" className="btn" onClick={() => revealLogs()}>
          Reveal logs
        </button>
      </Section>
      <Section
        title="Copy diagnostics"
        hint="Recent logs and versions in one file, for a bug report"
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
      <Section title="Reset layout" hint="Panel positions, widths and sidebar">
        <ConfirmButton label="Reset layout" onConfirm={resetLayout} />
      </Section>
      <Section
        title="Reset all settings"
        hint="Theme, fonts, shortcuts, layout and the rest. Keeps agent permissions and this computer’s name"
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
          className="btn btn--sm btn--primary"
          title={relaunchText().title}
          onClick={onRelaunch}
        >
          {relaunchText('Relaunch').label}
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
  } else if (s === 'unsupported') {
    branch = (
      <>
        <span className="about__updatestatus about__updatestatus--wrap" title={status?.message}>
          {status?.message ?? CHROME_STR.update.unsupported}
        </span>
        <AboutLink href={RELEASES_URL}>{CHROME_STR.update.releasesPage}</AboutLink>
      </>
    );
  } else {
    const checking = s === 'checking';
    branch = (
      <>
        {s === 'up-to-date' && !status?.notReady && (
          <span className="about__updatestatus about__updatestatus--ok">
            <IconCheck size={13} />
            Up to date
          </span>
        )}
        {s === 'no-preview' && (
          <span className="about__updatestatus">{CHROME_STR.update.noPreview}</span>
        )}
        {s === 'refused' && (
          <>
            <span className="about__updatestatus about__updatestatus--err about__updatestatus--wrap">
              {CHROME_STR.update.refused(status?.version)}
            </span>
            <AboutLink href={RELEASES_URL}>{CHROME_STR.update.releasesPage}</AboutLink>
          </>
        )}
        {s === 'error' && (
          <span
            className="about__updatestatus about__updatestatus--err about__updatestatus--wrap"
            title={status?.message}
          >
            {status?.message || CHROME_STR.update.checkFailed}
          </span>
        )}
        {s === 'error' && status?.command && <code>{status.command}</code>}
        <button
          type="button"
          className="btn btn--sm"
          onClick={onCheck}
          disabled={checking}
          aria-busy={checking || undefined}
        >
          {checking && <IconWorking size={12} />}
          {s === 'error' ? 'Retry' : 'Check now'}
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
        className="btn btn--sm"
        onClick={onShowReleaseNotes}
      >
        {CHROME_STR.releaseNotes.tab}
      </button>
    </div>
  );
}

const GOING_BACK_URL = `${GITHUB_URL}/blob/main/docs/release/going-back.md`;

/** Which versions this computer is offered. see docs/specs/2026-12-26-preview-and-stable.md §6 */
function UpdateChannelControl({
  status,
  installed,
}: {
  status: UpdateStatus | null;
  installed?: string;
}) {
  const { settings, update } = useSettings();
  const t = CHROME_STR.update;
  const channel = settings.updateChannel;
  const kept =
    channel === 'stable' && installed !== undefined && isPreview(installed) && !status?.willInstall;
  // The mark for "Up to date" would be wrong beside it, so it says why there is nothing newer.
  const notReady = channel === 'preview' ? status?.notReady : undefined;
  return (
    <div className="about__channel">
      <Segmented
        label={t.channel}
        value={channel}
        options={[
          { id: 'stable', label: t.stable },
          { id: 'preview', label: t.preview, name: `${t.preview}. ${t.previewHint}` },
        ]}
        onChange={(updateChannel) => update({ updateChannel })}
        // Each value walked through would be saved, and the update on offer taken back.
        selectOnArrow={false}
      />
      {channel === 'preview' && <p className="about__channelnote">{t.previewHint}</p>}
      <div role="status">
        {notReady && <p className="about__channelnote">{t.notReady(notReady)}</p>}
        {status?.willInstall && (
          <p className="about__channelnote">{t.willInstall(status.willInstall)}</p>
        )}
        {kept && <p className="about__channelnote">{t.previewKept}</p>}
      </div>
      {kept && <AboutLink href={GOING_BACK_URL}>{t.goingBack}</AboutLink>}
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
        <img className="about__logo" src="./logo.png" alt="Conduit logo" />
        <div className="about__herotext">
          <span className="about__name">Conduit</span>
          <span className="about__version">
            v{about?.version ?? '—'}
            {about && isPreview(about.version) && (
              <span className="about__previewlabel">{CHROME_STR.update.preview}</span>
            )}
          </span>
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
        {/* A browser tab has the version of the computer it shows. */}
        {isDesktop && (
          <div className="about__row">
            <span className="about__rowlabel">{CHROME_STR.update.channel}</span>
            <UpdateChannelControl status={updateStatus} installed={about?.version} />
          </div>
        )}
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

      {isDesktop && <LogTail />}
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
          <button type="button" className="btn btn--sm" onClick={load}>
            Refresh
          </button>
          <button
            type="button"
            className="btn btn--sm"
            onClick={copy}
            disabled={!state || state.off || !state.tail}
          >
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
      </div>
      {state?.off ? (
        <p className="about__logtailnote" title="Turn it on in General → Logging">
          Logging is off
        </p>
      ) : (
        <pre className="about__logtail">{state?.tail || 'No recent log entries.'}</pre>
      )}
    </div>
  );
}
