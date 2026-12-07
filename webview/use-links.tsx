import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { MachineActionResult, MachineView } from '../src/contracts/machines';
import { formatAddress } from '../src/network/addresses';
import type { GuestNetworkRequest } from '../src/protocol';
import type { Session } from '../src/types';
import type { PaletteEntry } from './components/command-palette';
import type { ConfirmState } from './components/confirm-dialog';
import type { MenuEntry, MenuItem } from './components/context-menu';
import { accessItems } from './components/guest-access';
import { machineActionLabel, machineStateAction } from './components/link-page';
import type { Connection, MachineAction } from './components/links-panel';
import type { DocsAction, OpenDoc } from './docs';
import { canShareGuestLink, visibleLink } from './guest-links-view-model';
import { IconPlus } from './icons';
import {
  connectMachine,
  disconnectMachine,
  openNeedsPerson,
  removeMachine,
  renameMachine,
  sshHosts,
  useMachineErrors,
} from './machines-store';
import { MACHINES_STR } from './machines-strings';
import { guestNetworkCall, useNetworkState } from './network-store';
import { projectAnnouncer } from './project-announcer';
import { pushToast } from './toast-store';

const NO_MACHINES: readonly MachineView[] = [];

function toastMachineFailure(r: MachineActionResult): void {
  if (!r.ok) pushToast({ message: MACHINES_STR.errorText(r.error), variant: 'error' });
}

export function useLinks({
  docs,
  dispatchDocs,
  shownSession,
  showTab,
  showConfirm,
  selectAgent,
  onMessage,
}: {
  docs: readonly OpenDoc[];
  dispatchDocs: (action: DocsAction) => void;
  shownSession: () => string;
  showTab: () => void;
  showConfirm: (confirm: ConfirmState) => void;
  selectAgent: (sessionId: string) => void;
  onMessage: (handle: string) => void;
}) {
  const [addMachineHosts, setAddMachineHosts] = useState<readonly string[] | null>(null);
  const [setupMachineId, setSetupMachineId] = useState<string | null>(null);
  const [guestPairing, setGuestPairing] = useState<'invite' | 'join' | null>(null);
  const [connectOpen, setConnectOpen] = useState(false);
  const [renameConnectionId, setRenameConnectionId] = useState<string>();
  const [connectionError, setConnectionError] = useState<{ id: string; message: string }>();
  const busy = useRef(new Set<string>());
  const [accessPending, setAccessPending] = useState<ReadonlySet<string>>(() => new Set());

  const changeGuestAccess = async (id: string, request: GuestNetworkRequest) => {
    if (busy.current.has(id)) return false;
    busy.current.add(id);
    setAccessPending(new Set(busy.current));
    setConnectionError((current) => (current?.id === id ? undefined : current));
    try {
      const result = await guestNetworkCall(request);
      if (!result.ok) setConnectionError({ id, message: result.message });
      return result.ok;
    } finally {
      busy.current.delete(id);
      setAccessPending(new Set(busy.current));
    }
  };
  const network = useNetworkState();
  const machineErrors = useMachineErrors();
  const machines = network?.machines ?? NO_MACHINES;
  const guestLinks = useMemo(
    () => network?.links.filter((link) => link.trust === 'guest').filter(visibleLink) ?? [],
    [network],
  );
  const connections = useMemo<Connection[]>(
    () => [
      ...guestLinks.map(
        (link): Connection => ({ kind: 'person', id: link.linkId, name: link.name, link }),
      ),
      ...machines.map(
        (machine): Connection => ({
          kind: 'machine',
          id: machine.machine_id,
          name: machine.machine,
          machine,
          error: machineErrors.get(machine.machine),
        }),
      ),
    ],
    [guestLinks, machines, machineErrors],
  );
  const openLinkTab = useCallback(
    (path: string) => {
      const owner = shownSession();
      showTab();
      dispatchDocs({ type: 'open', kind: 'connection', path, sessionId: owner, shown: owner });
    },
    [dispatchDocs, shownSession, showTab],
  );
  const openConnection = useCallback(
    (connection: Connection) => openLinkTab(connection.id),
    [openLinkTab],
  );
  const closeTab = (path: string) => dispatchDocs({ type: 'close', id: `connection:${path}` });
  useLayoutEffect(() => {
    for (const doc of docs) {
      if (doc.kind !== 'connection') continue;
      const name = connections.find((connection) => connection.id === doc.path)?.name;
      if (name && doc.title !== name) dispatchDocs({ type: 'setTitle', id: doc.id, title: name });
    }
  }, [docs, connections, dispatchDocs]);
  const openAddMachine = useCallback(() => {
    setAddMachineHosts([]);
    void sshHosts().then((hosts) => setAddMachineHosts((cur) => (cur === null ? cur : hosts)));
  }, []);
  const openNeedsPersonPane = useCallback(
    async (target: string) => {
      const opened = await openNeedsPerson(target);
      if (opened.sessionId) selectAgent(opened.sessionId);
      else
        pushToast({ message: MACHINES_STR.paneError(opened.error ?? 'failed'), variant: 'error' });
    },
    [selectAgent],
  );
  const onMachineAction = useCallback(
    (action: MachineAction, m: MachineView) => {
      if (action === 'copyFix') {
        void navigator.clipboard?.writeText(MACHINES_STR.fixLine(m));
        return;
      }
      if (action === 'disconnect') {
        void disconnectMachine(m.machine).then(toastMachineFailure);
        return;
      }
      // A row that last answered "ssh needs a person" opens the visible ssh pane (spec F1).
      if (machineErrors.get(m.machine)?.code === 'ssh_needs_person') {
        void openNeedsPersonPane(m.target);
        return;
      }
      // Connect and Retry: a failure is kept on the row by the machines store, not toasted.
      void connectMachine(m.machine);
    },
    [machineErrors, openNeedsPersonPane],
  );
  const onSetUpAgents = useCallback((m: MachineView) => setSetupMachineId(m.machine_id), []);
  const moveSessionToSpace: typeof projectAnnouncer.moveSession = (sessionId, projectId, text) => {
    const apply = () => projectAnnouncer.moveSession(sessionId, projectId, text);
    const guests = projectId ? (network?.moveAccessGains[sessionId]?.[projectId] ?? []) : [];
    if (guests.length === 0) {
      apply();
      return;
    }
    const names = new Intl.ListFormat().format(guests);
    showConfirm({
      title: `Move to “${text.target}”?`,
      message: `${names} will be able to message it.`,
      confirmLabel: 'Move',
      focusCancel: true,
      onConfirm: apply,
    });
  };
  const removeConnection = (connection: Connection) => {
    const { id, name, kind } = connection;
    const close = () => closeTab(id);
    const remove = async () => {
      setConnectionError(undefined);
      if (kind === 'machine') {
        const result = await removeMachine(id);
        if (result.ok) close();
        else toastMachineFailure(result);
        return;
      }
      if (await changeGuestAccess(id, { method: 'link.remove', params: { linkId: id } })) close();
      else openConnection(connection);
    };
    if (kind === 'person' && connection.link.revokedBy === 'peer') {
      void remove();
      return;
    }
    showConfirm({
      title: kind === 'person' ? `Remove ${name}?` : MACHINES_STR.removeTitle(name),
      message:
        kind === 'person'
          ? `${name} loses all access now. Unsent messages are marked not delivered.`
          : MACHINES_STR.removeBody,
      confirmLabel: kind === 'person' ? `Remove ${name}` : MACHINES_STR.remove,
      focusCancel: true,
      danger: true,
      onConfirm: () => void remove(),
    });
  };
  const renameConnection = async (connection: Connection, draft: string | null) => {
    setRenameConnectionId(undefined);
    const name = draft?.trim();
    if (!name || name === connection.name) return;
    setConnectionError(undefined);
    if (connection.kind === 'machine') {
      toastMachineFailure(await renameMachine(connection.id, name));
      return;
    }
    await changeGuestAccess(connection.id, {
      method: 'link.renameGuest',
      params: { linkId: connection.id, name },
    });
  };
  const connectionMenu = (connection: Connection, includeOpen = true): MenuItem[] => {
    const { name, kind } = connection;
    const items: MenuItem[] = includeOpen
      ? [{ label: 'Open', onClick: () => openConnection(connection) }]
      : [];
    const rename = {
      label: 'Rename',
      disabled: accessPending.has(connection.id),
      onClick: () => {
        openConnection(connection);
        setRenameConnectionId(connection.id);
      },
    };
    if (kind === 'person') {
      const revoked = connection.link.revokedBy === 'peer';
      if (includeOpen && !revoked)
        items.push({
          label: 'Message',
          disabled: !canShareGuestLink(connection.link),
          onClick: () => onMessage(formatAddress('you', connection.link.machineId)),
        });
      if (!revoked) items.push(rename);
      items.push({
        label: revoked ? `Forget ${name}` : `Remove ${name}…`,
        separatorBefore: !revoked,
        disabled: accessPending.has(connection.id),
        danger: true,
        onClick: () => removeConnection(connection),
      });
    } else {
      const machine = connection.machine;
      const action = machineStateAction(connection);
      if (includeOpen && action)
        items.push({
          label: machineActionLabel(action),
          onClick: () => onMachineAction(action, machine),
        });
      items.push(
        {
          label: MACHINES_STR.disconnect,
          disabled: machine.state === 'disabled',
          onClick: () => onMachineAction('disconnect', machine),
        },
        { label: MACHINES_STR.setUpAgents, onClick: () => onSetUpAgents(machine) },
        rename,
        {
          label: 'Remove…',
          separatorBefore: true,
          danger: true,
          onClick: () => removeConnection(connection),
        },
      );
    }
    return items;
  };
  // The palette reaches every machine action the rows offer (spec 9.2).
  const linkCommands: PaletteEntry[] = useMemo(
    () => [
      { id: 'cmd:connect', title: 'New link…', group: 'Commands', run: () => setConnectOpen(true) },
      ...connections.map(
        (connection): PaletteEntry => ({
          id: `cmd:openConnection:${connection.id}`,
          title: `Open ${connection.name}`,
          group: 'Commands',
          run: () => openConnection(connection),
        }),
      ),
      {
        id: 'cmd:addMachine',
        title: MACHINES_STR.paletteAdd,
        keywords: ['ssh', 'remote', 'computer'],
        group: 'Commands',
        icon: <IconPlus size={14} />,
        run: openAddMachine,
      },
      ...machines.map(
        (m): PaletteEntry => ({
          id: `cmd:setUpAgents:${m.machine_id}`,
          title: `${MACHINES_STR.setUpAgents}: ${m.machine}`,
          group: 'Commands',
          run: () => onSetUpAgents(m),
        }),
      ),
      ...machines.map(
        (m): PaletteEntry =>
          m.state === 'up' || m.state === 'degraded' || m.state === 'connecting'
            ? {
                id: `cmd:disconnectMachine:${m.machine_id}`,
                title: MACHINES_STR.paletteDisconnect(m.machine),
                group: 'Commands',
                run: () => onMachineAction('disconnect', m),
              }
            : {
                id: `cmd:connectMachine:${m.machine_id}`,
                title: MACHINES_STR.paletteConnect(m.machine),
                group: 'Commands',
                run: () => onMachineAction('connect', m),
              },
      ),
    ],
    [machines, connections, openConnection, openAddMachine, onMachineAction, onSetUpAgents],
  );
  const sessionAccessMenu = ({
    id: sessionId,
    projectId,
  }: Pick<Session, 'id' | 'projectId'>): MenuEntry[] =>
    guestLinks.flatMap((link) => {
      const { access } = link;
      if (!access || !canShareGuestLink(link)) return [];
      const row = access.sessionRows.find((item) => item.sessionId === sessionId);
      const inherited = projectId ? (access.spaceLevels[projectId] ?? 'none') !== 'none' : false;
      const current =
        inherited && (!row || row.level === 'inherit')
          ? 'inherit'
          : (access.effectiveLevels[sessionId] ?? 'none');
      return [
        {
          label: `Access for ${link.name}`,
          disabled: accessPending.has(link.linkId),
          submenu: () =>
            accessItems(
              current,
              async (level) => {
                if (
                  !(await changeGuestAccess(link.linkId, {
                    method: 'shares.setSessionLevel',
                    params: { linkId: link.linkId, sessionId, level },
                  }))
                )
                  openLinkTab(link.linkId);
              },
              inherited,
            ),
        },
      ];
    });

  return {
    network,
    machines,
    connections,
    openConnection,
    openLinkTab,
    addMachineHosts,
    setAddMachineHosts,
    setupMachineId,
    setSetupMachineId,
    guestPairing,
    setGuestPairing,
    connectOpen,
    setConnectOpen,
    renameConnectionId,
    connectionError,
    openAddMachine,
    openNeedsPersonPane,
    onMachineAction,
    linkCommands,
    moveSessionToSpace,
    removeConnection,
    renameConnection,
    connectionMenu,
    sessionAccessMenu,
    changeGuestAccess,
    accessPending,
  };
}
