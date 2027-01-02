import type { AgentCli } from '@conduit/workspace/conduit-mcp/install-types';
import { split } from '@conduit/workspace/contracts/machine-id';
import type { ServerSettings } from '@conduit/workspace/contracts/server-protocol';
import type { AboutInfo } from '@conduit/workspace/protocol';
import type { ChangesViewMode } from '@conduit/workspace/settings';
import type { AgentDefinition, Session } from '@conduit/workspace/types';
import {
  Fragment,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { hasSetupAttention } from '../agent-setup/agent-setup-group';
import { AGENT_SETUP_STR } from '../agent-setup/agent-setup-strings';
import { type BackHandler, McpSection } from '../agent-setup/mcp-section';
import { useAgentSetup } from '../agent-setup/use-agent-setup';
import { canReloadTabForUpdate, isBrowserShell, isDesktop, personAsks } from '../bridge';
import { ConfirmDialog, type ConfirmState } from '../components/confirm-dialog';
import { SelectField } from '../components/select-field';
import { IconChevron, IconCloudOff, IconMonitor } from '../icons';
import { Waiting } from '../loading/loading';
import { useSlidingFill } from '../motion/sliding-fill';
import { useSurface } from '../motion/surfaces';
import { onDemandView } from '../on-demand-view';
import { useOverlayEntry } from '../overlays/use-overlay-entry';
import { AccountPage, accountSearchRows } from '../pages/account';
import type { ActivityScope } from '../permissions/permissions-activity';
import type { ActivityExceptionSource } from '../permissions/permissions-activity-why';
import type { AssignmentExceptionSeed } from '../permissions/permissions-assignments';
import type { OpenSessionActivity } from '../permissions/session-permissions-details';
import { ReleaseNotesPage } from '../release-notes/release-notes-page';
import type { UpdateStatus } from '../release-notes/update-card';
import { NetworkSettings, networkSearchRows } from '../sharing/network-settings';
import { CHROME_STR } from '../shell/chrome-strings';
import { quietPointerFocus } from '../shell/dashboard-pointer-focus';
import { NavigationContext, useDirectory, useNetworkStore } from '../shell/seams';
import { useMarked } from '../shell/use-marked';
import { isMac } from '../shortcuts';
import { BackgroundView } from './background-view';
import { SettingsHeadSlot } from './head-slot';
import { RemoteSettingsPage } from './machine-page';
import type { SearchFocus } from './search-index';
import { aboutGroups } from './sections/about';
import { LocalAgents } from './sections/agents';
import { appearanceGroups } from './sections/appearance';
import { generalGroups } from './sections/general';
import { LocalMachine, machineGroups } from './sections/machine';
import { ToolsOffHint, ToolsSwitch } from './sections/permissions';
import { SettingGroups } from './setting-groups';
import { useSettings } from './settings';
import { useSettingsMachine, useSettingsMachines } from './settings-machines';
import {
  MACHINE_PAGES,
  PAGE_NAMES,
  type PermissionsTab,
  type SettingsPageId,
  settingsGroups,
} from './settings-route';
import { SettingsSearchField, SettingsSearchResults, useSettingsSearch } from './settings-search';
import { SettingsTargetProvider } from './settings-target';
import { ShortcutsTab, useShortcutSettings } from './shortcuts-tab';
import { useSettingFocus } from './use-setting-focus';
import '../shell/dashboard-frame.css';
import './settings-nav.css';
import '../components/loading-places.css';

const LocalFolders = onDemandView(
  async () => (await import('../dashboard/library/local-folders')).LocalFolders,
  () => <Waiting kind="rows" label="Loading Library…" room={216} />,
);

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
  initialPermissionsTab = 'roles',
  phone = false,
  initialAboutReleaseNotes = false,
  about,
  initialCli,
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
  initialTab?: SettingsPageId;
  initialPermissionsTab?: PermissionsTab;
  /** A phone shows one level at a time. */
  phone?: boolean;
  /** Opens About with the release-notes sub-page (What's new, status bar, About button). */
  initialAboutReleaseNotes?: boolean;
  about?: AboutInfo;
  /** Opens Agents at that CLI's row (banner, card menu). */
  initialCli?: AgentCli;
  /** An assignment point key; the Agents tab of Permissions opens that agent. */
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
  onPageChange?: (name: string | null, detail?: string) => void;
  /** The same path as the Changes header toggle, so switching to All unpins (spec D15). */
  onSetChangesView?: (view: ChangesViewMode) => void;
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
  const { settings, update, resetAll } = useSettings();
  const [requestedTab, setTab] = useState<SettingsPageId>(
    initialAboutReleaseNotes ? 'about' : (initialTab ?? 'general'),
  );
  const [atList, setAtList] = useState(initialTab === undefined && !initialAboutReleaseNotes);
  const listShown = phone && atList;
  const machines = useSettingsMachines();
  const navigation = useContext(NavigationContext);
  // A browser has no computer of its own, so it shows a machine only once one is named.
  const [pickedId, setPickedId] = useState<string | null>(initialMachineId ?? null);
  const picked = useSettingsMachine(pickedId);
  const [olderMachines, setOlderMachines] = useState<Record<string, string>>({});
  const onMachineCompatibility = useCallback((id: string, version: string, older: boolean) => {
    setOlderMachines((known) => {
      if (older) return known[id] === version ? known : { ...known, [id]: version };
      if (!Object.hasOwn(known, id)) return known;
      const next = { ...known };
      delete next[id];
      return next;
    });
  }, []);
  const signedIn = useDirectory() !== null;
  const store = useNetworkStore();
  const account = useSyncExternalStore(store.subscribe, store.status);
  const signedOut = account === 'signed-out';
  const env = {
    phone,
    signedIn,
    signedOut,
    hasMachine: !isBrowserShell() || picked !== null,
  };
  const groups = settingsGroups(env);
  const tab = groups.some(({ pages }) => pages.includes(requestedTab)) ? requestedTab : 'general';
  // The picker changes what these pages show; the others belong to the person or this window.
  const remote = picked && MACHINE_PAGES.includes(tab) ? picked : null;
  const dirtyDraft = useRef(false);
  const assignmentDraft = useRef(false);
  const [nothingToLose, setNothingToLose] = useState(true);
  const draftEdited = useCallback((dirty: boolean) => {
    dirtyDraft.current = dirty;
    setNothingToLose(!dirty && !assignmentDraft.current);
  }, []);
  const assignmentEdited = useCallback((dirty: boolean) => {
    assignmentDraft.current = dirty;
    setNothingToLose(!dirty && !dirtyDraft.current);
  }, []);
  const [leaveDialog, setLeaveDialog] = useState<ConfirmState | null>(null);
  const navigate = useCallback((action: () => void, onlyAssignment = false) => {
    if (!assignmentDraft.current && (onlyAssignment || !dirtyDraft.current)) {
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
  function openPermissionsTab(next: PermissionsTab) {
    if (next !== permissionsTab) navigate(() => setPermissionsTab(next), true);
  }
  function selectMachine(id: string | null) {
    if ((picked?.machineId ?? null) === id) return;
    navigate(() => {
      if (id) personAsks(id);
      setPickedId(id);
      setAboutReleaseNotes(false);
      // The picker heads the machine's pages, so from any other page it leads to the machine.
      setTab(MACHINE_PAGES.includes(tab) ? tab : 'machine');
      setAtList(false);
    });
  }

  const agentSetup = useAgentSetup(!isBrowserShell() && serverConnected, tab === 'agents');
  const [aboutReleaseNotes, setAboutReleaseNotes] = useState(initialAboutReleaseNotes);
  const checkWebUpdate = useEffectEvent(() => onCheckUpdate?.());
  useEffect(() => {
    if (tab === 'about' && canReloadTabForUpdate()) checkWebUpdate();
  }, [tab]);

  const paneRef = useRef<HTMLDivElement>(null);
  const releaseNotesBtnRef = useRef<HTMLButtonElement>(null);
  const releaseNotesBackRef = useRef<HTMLButtonElement>(null);
  const pendingReleaseNotesBtnFocusRef = useRef(false);
  useLayoutEffect(() => {
    if (aboutReleaseNotes) {
      if (paneRef.current) paneRef.current.scrollTop = 0;
      releaseNotesBackRef.current?.focus();
    } else if (pendingReleaseNotesBtnFocusRef.current) {
      if (paneRef.current) paneRef.current.scrollTop = 0;
      pendingReleaseNotesBtnFocusRef.current = false;
      releaseNotesBtnRef.current?.focus();
    }
  }, [aboutReleaseNotes]);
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
  // Spent once the row has taken focus, so coming back to Agents doesn't pull it again.
  const [focusCli, setFocusCli] = useState(initialCli);
  const spendFocusCli = useCallback(() => setFocusCli(undefined), []);
  const [permissionsTab, setPermissionsTab] = useState<PermissionsTab>(initialPermissionsTab);
  const [agentKey, setAgentKey] = useState(initialAgentKey);
  const spendAgentKey = useCallback(() => {
    setAgentKey(undefined);
  }, []);
  const target = {
    initialTab,
    initialMachineId,
    initialPermissionsTab,
    initialAgentKey,
    initialCli,
    initialAboutReleaseNotes,
  };
  const targetRef = useRef(target);
  targetRef.current = target;
  const seenNavSeq = useRef(navSeq);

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

  const leaveReleaseNotes = useCallback(() => {
    setAboutReleaseNotes(false);
    pendingReleaseNotesBtnFocusRef.current = true;
  }, []);

  const openReleaseNotes = () => {
    search.setQuery('');
    setAtList(false);
    setTab('about');
    setAboutReleaseNotes(true);
  };

  const [background, setBackground] = useState<{
    trigger: HTMLButtonElement;
    returning: boolean;
  } | null>(null);
  const returnFocus = useRef<HTMLButtonElement | null>(null);
  const finishBackground = useCallback(() => setBackground(null), []);
  const closeBackground = () =>
    setBackground((current) => current && { ...current, returning: true });
  useLayoutEffect(() => {
    if (!background && returnFocus.current) {
      returnFocus.current.focus({ preventScroll: true });
      returnFocus.current = null;
    }
  }, [background]);

  const nestedBack = useRef<BackHandler | null>(null);
  const registerBack = useCallback((handler: BackHandler | null) => {
    nestedBack.current = handler;
  }, []);
  const onEscape = () => {
    if (background) return closeBackground();
    if (search.query) return search.setQuery('');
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
  const activeRef = useRef<HTMLButtonElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const focusOnPage = useSettingFocus(pageRef);

  /** Every way to a page from within Settings, so each one asks about drafts and moves the focus. */
  function openPage(page: SettingsPageId, focus: SearchFocus, nextTab?: PermissionsTab) {
    const moving = page !== tab || (nextTab !== undefined && nextTab !== permissionsTab);
    const show = () => {
      if (moving || aboutReleaseNotes) setAboutReleaseNotes(false);
      setTab(page);
      if (nextTab) setPermissionsTab(nextTab);
      setAtList(false);
      focusOnPage(focus);
    };
    if (page !== tab) navigate(show);
    else if (moving) navigate(show, true);
    else show();
  }
  const appearance = appearanceGroups({
    settings,
    update,
    openBackground(trigger) {
      returnFocus.current = trigger;
      setBackground({ trigger, returning: false });
    },
  });
  const general = generalGroups({
    settings,
    update,
    resetAll,
    desktop: isDesktop && !isBrowserShell(),
    phone,
    mac,
    serverConnected: serverConnected || isBrowserShell(),
  });
  const aboutRows = aboutGroups({
    about,
    updateStatus: updateStatus ?? null,
    onCheckUpdate: onCheckUpdate ?? (() => {}),
    onRelaunch: onRelaunch ?? (() => {}),
    releaseNotesBtnRef,
    onShowReleaseNotes: openReleaseNotes,
    settings,
    update,
    mac,
  });
  const shortcuts = useShortcutSettings({ settings, update, showing: tab === 'shortcuts' });
  const appRows = {
    ...(signedIn && { account: accountSearchRows(signOut), network: networkSearchRows() }),
    general,
    appearance,
    machine: machineGroups(
      {
        agents: picked ? [] : agents,
        agentsKnown: !picked,
        writable: picked ? undefined : serverConnected,
        defaultAgentMissing: !picked && missingServerKeys?.includes('defaultAgentId'),
      },
      { allowRemoteAccess: picked?.remoteAccess !== false },
    ),
    about: aboutRows,
    ...(!phone && { shortcuts: [shortcuts.rows] }),
  };
  const search = useSettingsSearch(
    {
      desktop: isDesktop && !isBrowserShell(),
      browser: isBrowserShell(),
      mac,
      phone,
      signedIn,
      signedOut,
      machine: picked
        ? { kind: 'remote', name: picked.name }
        : isBrowserShell()
          ? null
          : { kind: 'local' },
      theme: settings.theme,
    },
    (hit) => {
      if (hit.page === 'library' && !signedOut) {
        openLibrary();
        return;
      }
      openPage(hit.page, hit.focus, hit.tab);
    },
    appRows,
  );

  const { setQuery } = search;
  useEffect(() => {
    if (seenNavSeq.current === navSeq) return;
    seenNavSeq.current = navSeq;
    const next = targetRef.current;
    navigate(() => {
      setPickedId((current) => next.initialMachineId ?? (isBrowserShell() ? current : null));
      setTab(next.initialAboutReleaseNotes ? 'about' : (next.initialTab ?? 'general'));
      setAtList(next.initialTab === undefined && !next.initialAboutReleaseNotes);
      setAboutReleaseNotes(next.initialAboutReleaseNotes);
      setPermissionsTab(next.initialPermissionsTab);
      setQuery('');
      setAgentKey(next.initialAgentKey);
      setFocusCli(next.initialCli);
    });
  }, [navSeq, navigate, setQuery]);

  // With an account there is a Dashboard, and the Library is there. While that isn't known yet,
  // Settings stays: without one it has the only way to the local folders.
  const libraryElsewhere = !signedOut && account !== 'loading';
  const leavesForLibrary = requestedTab === 'library' && libraryElsewhere;
  useEffect(() => {
    if (!leavesForLibrary) return;
    onClose();
    navigation?.go({ view: 'dashboard', section: 'library' });
  }, [leavesForLibrary, onClose, navigation]);

  // The level that was left takes the focus with it, so the one shown takes it over.
  useLayoutEffect(() => {
    if (listShown) (activeRef.current ?? backRef.current)?.focus();
  }, [listShown]);

  function openLibrary() {
    navigate(() => {
      if (!libraryElsewhere) return setTab('library');
      onClose();
      navigation?.go({ view: 'dashboard', section: 'library' });
    });
  }

  const [headSlot, setHeadSlot] = useState<HTMLElement | null>(null);
  const [roleName, setRoleName] = useState<string>();
  const pageName = PAGE_NAMES[tab];
  const machineName = remote?.name ?? 'This computer';
  const title =
    tab === 'machine'
      ? machineName
      : MACHINE_PAGES.includes(tab) && !phone
        ? `${pageName} on ${machineName}`
        : pageName;
  const crumb = search.searching ? 'Search' : pageName;
  const detail = !search.searching && tab === 'permissions' ? roleName : undefined;
  useLayoutEffect(() => {
    onPageChange?.(crumb, detail);
    return () => onPageChange?.(null);
  }, [crumb, detail, onPageChange]);

  const pageButton = (id: SettingsPageId) => (
    <button
      key={id}
      ref={tab === id ? activeRef : undefined}
      type="button"
      // In a list that stands alone nothing is chosen.
      className={`settings__navitem ${tab === id && !phone && !search.searching ? 'settings__navitem--active' : ''}`}
      aria-current={tab === id && !phone ? 'page' : undefined}
      onClick={() => {
        search.setQuery('');
        openPage(id, 'heading');
      }}
    >
      {PAGE_NAMES[id]}
      {id === 'agents' && !picked && hasSetupAttention(agentSetup.status) && (
        <>
          <span className="settings__navattention agent-setup-dot" aria-hidden="true" />
          <span className="sr-only">{AGENT_SETUP_STR.attention}</span>
        </>
      )}
      {phone && <IconChevron size={14} className="settings__navchevron" />}
    </button>
  );
  const machineOptions = [
    ...(isBrowserShell()
      ? picked
        ? []
        : [{ value: '', label: 'Pick a machine', mark: <IconMonitor size={14} /> }]
      : [{ value: '', label: 'This computer', mark: <IconMonitor size={14} /> }]),
    ...(picked?.state === 'revoked' ? [...machines, picked] : machines).map((machine) => ({
      value: machine.machineId,
      label: machine.name,
      mark: <IconMonitor size={14} />,
      detail:
        machine.state === 'revoked'
          ? 'Not available'
          : machine.state !== 'up'
            ? 'Offline'
            : machine.version && olderMachines[machine.machineId] === machine.version
              ? 'Older'
              : undefined,
    })),
  ];
  const listHidden = phone && search.searching;

  useMarked(pageRef, '.shell', 'data-settings');
  useMarked(pageRef, '.shell', 'data-settings-background', !!background);

  return (
    <>
      <div
        ref={pageRef}
        className="settings-page"
        role="region"
        aria-label="Settings"
        inert={!!background}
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
            <SettingsSearchField search={search} />
            {listHidden && (
              <SettingsTargetProvider machineId={picked?.machineId ?? null}>
                <SettingsSearchResults search={search} serverConnected={serverConnected} />
              </SettingsTargetProvider>
            )}
            {!listHidden && (
              <>
                {groups.map(
                  (group) =>
                    group.id !== 'machine' && (
                      <Fragment key={group.id}>
                        <div className="settings__navgroup">
                          {group.id === 'you' ? 'You' : 'This app'}
                        </div>
                        {group.pages.map(pageButton)}
                      </Fragment>
                    ),
                )}
                <div className="settings__navmachine">
                  <SelectField
                    ariaLabel="Settings machine"
                    value={picked?.machineId ?? ''}
                    options={machineOptions}
                    disabled={isBrowserShell() && machines.length === 0 && !picked}
                    onChange={(id) => selectMachine(id || null)}
                  />
                </div>
                {groups.find(({ id }) => id === 'machine')?.pages.map(pageButton)}
              </>
            )}
          </nav>

          <div ref={mainRef} className="settings__main" hidden={listShown}>
            {search.searching && !phone && (
              <>
                <header className="settings__head">
                  <h1 className="settings__title">{search.query}</h1>
                </header>
                <div className="settings__pane">
                  <SettingsTargetProvider machineId={picked?.machineId ?? null}>
                    <SettingsSearchResults search={search} serverConnected={serverConnected} />
                  </SettingsTargetProvider>
                </div>
              </>
            )}
            <SettingsTargetProvider
              machineId={remote?.machineId ?? null}
              loadMcp={tab === 'permissions' || tab === 'agents'}
            >
              <header className="settings__head" hidden={search.searching && !phone}>
                {aboutReleaseNotes ? (
                  <button
                    ref={releaseNotesBackRef}
                    type="button"
                    className="iconbtn iconbtn--rot settings-release-notes-back"
                    aria-label={CHROME_STR.back}
                    onClick={leaveReleaseNotes}
                  >
                    <IconChevron size={16} />
                  </button>
                ) : phone && !atList ? (
                  <button
                    type="button"
                    className="iconbtn iconbtn--rot settings-page__up"
                    title={CHROME_STR.settingsSections}
                    aria-label={CHROME_STR.settingsSections}
                    onClick={() => setAtList(true)}
                  >
                    <IconChevron size={16} />
                  </button>
                ) : null}
                <h1 ref={titleRef} tabIndex={-1} className="settings__title">
                  {aboutReleaseNotes ? CHROME_STR.releaseNotes.tab : title}
                </h1>
                {tab === 'agents' && remote?.state === 'down' && (
                  <span className="machine-settings__offline" role="status">
                    <IconCloudOff size={14} aria-hidden="true" />
                    Offline
                  </span>
                )}
                <div ref={setHeadSlot} className="settings__headactions">
                  {tab === 'permissions' && !phone && remote?.state !== 'revoked' && (
                    <ToolsSwitch serverConnected={serverConnected} />
                  )}
                </div>
              </header>
              <div
                ref={paneRef}
                data-tab={tab}
                hidden={search.searching && !phone}
                className={`settings__pane${tab === 'permissions' ? ' settings__pane--mcp' : ''}${tab === 'library' ? ' settings__pane--library' : ''}`}
              >
                {phone && tab === 'permissions' && remote?.state !== 'revoked' && (
                  <ToolsSwitch serverConnected={serverConnected} />
                )}
                {remote ? (
                  <SettingsHeadSlot value={headSlot}>
                    {!(tab === 'machine' && search.searching) && (
                      <RemoteSettingsPage
                        page={tab}
                        permissionsTab={permissionsTab}
                        onPermissionsTabChange={openPermissionsTab}
                        onRoleNameChange={setRoleName}
                        onOpenLibrary={openLibrary}
                        titleRef={titleRef}
                        registerBack={registerBack}
                        onDraftDirty={draftEdited}
                        onAssignmentDraftChange={assignmentEdited}
                        navigate={navigate}
                        onMachineCompatibility={onMachineCompatibility}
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
                    )}
                  </SettingsHeadSlot>
                ) : (
                  <>
                    <SettingsHeadSlot value={headSlot}>
                      {tab === 'account' && <AccountPage signOut={signOut} />}
                      {tab === 'network' && <NetworkSettings />}
                    </SettingsHeadSlot>
                    {tab === 'appearance' && !(search.searching && !phone) && (
                      <SettingGroups columns={appearance} />
                    )}
                    {tab === 'general' && !(search.searching && !phone) && (
                      <SettingGroups columns={general} />
                    )}
                    {tab === 'machine' && !search.searching && (
                      <LocalMachine
                        agents={agents}
                        serverConnected={serverConnected}
                        defaultAgentMissing={missingServerKeys?.includes('defaultAgentId') ?? false}
                      />
                    )}
                    {tab === 'agents' && (
                      <SettingsHeadSlot value={headSlot}>
                        <LocalAgents
                          agentSetup={agentSetup}
                          focusCli={focusCli}
                          onFocusCliSpent={spendFocusCli}
                          serverConnected={serverConnected}
                          onDraftDirty={draftEdited}
                          registerBack={registerBack}
                          navigate={navigate}
                        />
                      </SettingsHeadSlot>
                    )}
                    {tab === 'permissions' && (
                      <>
                        <ToolsOffHint serverConnected={serverConnected} />
                        <McpSection
                          tab={permissionsTab}
                          onRoleNameChange={setRoleName}
                          onTabChange={openPermissionsTab}
                          onDirtyChange={draftEdited}
                          onAssignmentDraftChange={assignmentEdited}
                          onOpenLibrary={openLibrary}
                          serverConnected={serverConnected}
                          sessions={shownSessions}
                          exceptionSeed={shownSeed}
                          onExceptionSeedConsumed={onActivityExceptionSeedConsumed}
                          focusedAgentKey={agentKey}
                          onFocusAgentSpent={spendAgentKey}
                          onOpenSessionActivity={onOpenSessionActivity}
                          onRelaunchPermissionSession={onRelaunchPermissionSession}
                          activityScope={shownScope}
                          onAddActivityException={(source) =>
                            onAddActivityException?.(source, null)
                          }
                          registerBack={registerBack}
                        />
                      </>
                    )}
                    {tab === 'library' && signedOut && (
                      <LocalFolders registerBack={registerBack} titled={false} />
                    )}
                    {tab === 'shortcuts' && !(search.searching && !phone) && (
                      <ShortcutsTab {...shortcuts} />
                    )}
                    {tab === 'about' &&
                      (aboutReleaseNotes ? (
                        <ReleaseNotesPage />
                      ) : (
                        !(search.searching && !phone) && <SettingGroups columns={aboutRows} />
                      ))}
                  </>
                )}
              </div>
            </SettingsTargetProvider>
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
      {shortcuts.overlay}
      {background && (
        <BackgroundView
          settings={settings}
          update={update}
          frame={pageRef}
          trigger={background.trigger}
          returning={background.returning}
          phone={phone}
          onClose={closeBackground}
          onReturned={finishBackground}
        />
      )}
    </>
  );
}
