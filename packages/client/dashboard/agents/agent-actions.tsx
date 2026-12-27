import type { SessionEntry } from '@conduit/protocol/network/directory';
import { wouldCreateTreeCycle } from '@conduit/workspace/tree-cycle';
import {
  CornerDownRight,
  LogOut,
  Monitor,
  PanelLeft,
  Pencil,
  Plug,
  Square,
  UserPlus,
} from 'lucide-react';
import { type ReactNode, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ConfirmDialog, type ConfirmState } from '../../components/confirm-dialog';
import { ContextMenu, type MenuEntry, type MenuState } from '../../components/context-menu';
import { isSecondPress } from '../../components/menu-button';
import { removingRow } from '../../components/row-removal';
import { requestHost } from '../../host-request';
import { MCP_STR } from '../../messages/conduit-mcp-strings';
import { agentRow, openFrom } from '../../motion/travellers';
import { pushToast } from '../../overlays/toast-store';
import { moveAgents } from '../../sessions/move-agents';
import { MOVE_STR } from '../../sessions/move-strings';
import { sessionMachine } from '../../sessions/session-machine';
import { SIDEBAR_STR } from '../../sessions/sidebar-strings';
import { useDialogs, useNavigation, useNetworkStore } from '../../shell/seams';
import type { AgentListActions } from './agent-list';
import { type AgentRow, programOf, type Space, sessionKey } from './agent-tree';
import { AGENTS_STR } from './agents-strings';
import { needsSetUp } from './needs-set-up';
import { SpaceNameDialog } from './new-space';
import { agentId } from './travelling-row';

const { menu: MENU } = AGENTS_STR;
const ANSWER_MS = 15_000;

export interface AgentActions extends AgentListActions {
  /** The agent under the pointer while one is dragged. */
  readonly dragged: AgentRow | null;
  move(row: AgentRow, to: Space): void;
  canPlace(row: AgentRow, space: Space): boolean;
  /** Empty for someone else's space, which only its owner can change. */
  spaceMenu(space: Space): MenuEntry[];
  readonly overlays: ReactNode;
}

/** What a person can do to an agent or a space from here. The engine and the Cloud check every one again. */
export function useAgentActions(): AgentActions {
  const store = useNetworkStore();
  const { go, place } = useNavigation();
  const placeNow = useRef(place);
  useLayoutEffect(() => {
    placeNow.current = place;
  }, [place]);
  const { share, moveAgent, endWithUnsavedText } = useDialogs();
  const [menu, setMenu] = useState<(MenuState & { row: string }) | null>(null);
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renamingSpace, setRenamingSpace] = useState<Space | null>(null);
  const [dragged, setDragged] = useState<AgentRow | null>(null);

  return useMemo(() => {
    const address = ({ session }: AgentRow) => agentId(session, store.thisMachine);
    const nameOf = (person: string | null) =>
      store.directory()?.people.find((entry) => entry.id === person)?.name ?? '';

    const change = async (
      row: AgentRow,
      ask: { type: 'kill' } | { type: 'rename'; name: string },
      isDone: (session: SessionEntry | undefined) => boolean,
      failed: string,
    ) => {
      const reply = await requestHost(
        (requestId) => ({ ...ask, id: address(row), requestId }),
        ['session:opResult'],
        ANSWER_MS,
      );
      // Without an answer it may be done all the same.
      const now = store.directory()?.sessions.find((entry) => sessionKey(entry) === row.key);
      const done = reply ? reply.ok : isDone(now);
      if (!done) pushToast({ message: failed, variant: 'error' });
      return done;
    };

    const mine = (row: AgentRow) => row.session.access === 'owner';
    const controls = (row: AgentRow) =>
      row.session.access !== 'view' && row.machine.online !== false;
    const agentAt = (id: string) =>
      store.directory()?.sessions.find((entry) => agentId(entry, store.thisMachine) === id);
    const deviceOf = (entry: SessionEntry) =>
      sessionMachine(
        store.directory()?.machines.find(({ id }) => id === entry.machine),
        entry,
      );
    const parentKeys = () => {
      const up = new Map(
        store
          .directory()
          ?.sessions.map((entry) => [
            sessionKey(entry),
            entry.openedBy ? sessionKey(entry.openedBy) : null,
          ]),
      );
      return (key: string) => up.get(key) ?? null;
    };
    const canDirect = (row: AgentRow, parent: SessionEntry, parentOf = parentKeys()) =>
      parent.access !== 'view' &&
      parentOf(row.key) !== sessionKey(parent) &&
      !wouldCreateTreeCycle(parentOf, new Set([row.key]), sessionKey(parent));
    const moveUnder = async (row: AgentRow, parent: SessionEntry | null) => {
      const { failure, waiting } = await moveAgents(
        [address(row)],
        parent && agentId(parent, store.thisMachine),
        {
          thisMachine: store.thisMachine,
          confirm: setConfirm,
          describe(id) {
            const entry = agentAt(id);
            const up = entry?.openedBy;
            const device = entry && deviceOf(entry);
            return {
              name: entry?.title,
              parent: up ? agentAt(agentId(up, store.thisMachine))?.title : undefined,
              machine: device?.name,
              offline: device?.online === false,
            };
          },
        },
      );
      if (failure) pushToast({ message: failure, variant: 'error' });
      else if (waiting.length > 0) pushToast({ message: MOVE_STR.willMove(1), variant: 'info' });
    };
    const moveFailed = (row: AgentRow, to: Space) =>
      pushToast({ message: AGENTS_STR.moveFailed(row.session.title, to.name), variant: 'error' });
    /** The Cloud refuses it when anyone else is in there by now. */
    const send = async (row: AgentRow, to: Space) => {
      const { machine, session } = row.session;
      const moved = await store.cloud.call('PUT spaces/:id/sessions', {
        params: { id: to.id },
        body: { machine, session, in: true, people: [to.owner, ...to.people] },
      });
      if (!moved.ok) moveFailed(row, to);
    };
    /** `agreed` holds who the person was told about. Both sides are read anew, since a menu or a question can stay open. */
    const move = (row: AgentRow, to: Space, agreed?: ReadonlySet<string>) => {
      const directory = store.directory();
      const session = directory?.sessions.find((entry) => sessionKey(entry) === row.key);
      const target = directory?.spaces.find((space) => space.id === to.id);
      if (!directory || session?.access !== 'owner' || !target) {
        moveFailed(row, to);
        return;
      }
      if (session.space === target.id) return;
      if (!agreed && moveAgent(session, target)) return;
      const from = directory.spaces.find((space) => space.id === session.space);
      const already = new Set([directory.me, from?.owner, ...(from?.people ?? [])]);
      const gains = new Set([target.owner, ...target.people].filter((id) => !already.has(id)));
      const same = agreed?.size === gains.size && [...gains].every((id) => agreed.has(id));
      if (gains.size === 0 || same) {
        void send(row, target);
        return;
      }
      setConfirm({
        title: AGENTS_STR.moveShares.title(session.title, target.name),
        message: '',
        viewers: {
          space: target.name,
          people: [...gains].map((id) => ({ id, name: nameOf(id) })),
        },
        confirmLabel: AGENTS_STR.moveShares.move,
        onConfirm: () => move(row, to, gains),
      });
    };

    const takeOut = async (row: AgentRow, from: Space) => {
      const { machine, session, title } = row.session;
      if (mine(row) && moveAgent(row.session, null)) return;
      const left = await store.cloud.call('PUT spaces/:id/sessions', {
        params: { id: from.id },
        body: { machine, session, in: false },
      });
      if (!left.ok)
        pushToast({ message: AGENTS_STR.takeOutFailed(title, from.name), variant: 'error' });
    };

    const stop = (row: AgentRow) => {
      const end = () => {
        removingRow(row.key);
        return change(
          row,
          { type: 'kill' },
          (session) => !session || session.state === 'ended',
          AGENTS_STR.stop.failed(row.session.title),
        );
      };
      if (endWithUnsavedText(address(row), end)) return;
      setConfirm({
        title: AGENTS_STR.stop.title(row.session.title),
        message: AGENTS_STR.stop.message(row.session.title, row.machine.name),
        confirmLabel: MENU.stop,
        danger: true,
        onConfirm: () => void end(),
      });
    };

    const open = (row: AgentRow) => {
      openFrom(agentRow(address(row)));
      go({ view: 'editor', session: address(row) });
    };
    const targetName = (entry: SessionEntry) => {
      const { name } = deviceOf(entry);
      return name ? `${entry.title} · ${name}` : entry.title;
    };
    const rowMenu = (row: AgentRow): MenuEntry[] => {
      const offline = row.machine.online === false;
      const refused = row.session.access === 'view' ? MENU.onlyOwner(nameOf(row.owner)) : null;
      const reason = refused ?? (offline ? AGENTS_STR.offline(row.machine.name) : undefined);
      const blocked = { disabled: reason !== undefined, title: reason };
      const spaces = (store.directory()?.spaces ?? []).filter(
        (space) => space.id !== row.session.space,
      );
      const current = store.directory()?.spaces.find((space) => space.id === row.session.space);
      const leaves = current && (mine(row) || current.owner === store.directory()?.me);
      return [
        { label: MENU.open, icon: <PanelLeft size={15} />, onClick: () => open(row) },
        {
          label: MENU.rename,
          icon: <Pencil size={15} />,
          ...blocked,
          onClick: () => setRenaming(row.key),
        },
        {
          label: SIDEBAR_STR.menu.moveUnder,
          icon: <CornerDownRight size={15} />,
          ...blocked,
          submenu: () => {
            const parents = parentKeys();
            return [
              {
                label: SIDEBAR_STR.menu.topLevel,
                disabled: !row.session.openedBy,
                onClick: () => void moveUnder(row, null),
              },
              ...(store.directory()?.sessions ?? [])
                .filter((entry) => entry.state !== 'ended' && canDirect(row, entry, parents))
                .map((entry) => ({
                  key: sessionKey(entry),
                  label: targetName(entry),
                  onClick: () => void moveUnder(row, entry),
                })),
            ];
          },
        },
        mine(row)
          ? {
              label: MENU.move,
              icon: <Monitor size={15} />,
              disabled: spaces.length === 0,
              submenu: () =>
                spaces.map((space) => ({
                  key: space.id,
                  label: space.name,
                  onClick: () => move(row, space),
                })),
            }
          : {
              label: MENU.move,
              icon: <Monitor size={15} />,
              disabled: true,
              title: MENU.onlyOwner(nameOf(row.owner)),
              onClick: () => {},
            },
        ...(leaves
          ? [
              {
                label: MENU.takeOut(current.name),
                icon: <LogOut size={15} />,
                onClick: () => void takeOut(row, current),
              },
            ]
          : []),
        {
          label: MENU.share,
          icon: <UserPlus size={15} />,
          disabled: !mine(row),
          title: mine(row) ? undefined : MENU.onlyOwner(nameOf(row.owner)),
          onClick: () =>
            share({ kind: 'session', machine: row.session.machine, session: row.session.session }),
        },
        {
          label: MENU.stop,
          icon: <Square size={15} />,
          danger: true,
          separatorBefore: true,
          ...blocked,
          onClick: () => stop(row),
        },
      ];
    };

    const openMenu: AgentListActions['menu'] = (row, at, keyboard) => {
      if (isSecondPress(menu, at)) {
        setMenu(null);
        return;
      }
      const opening = {};
      setMenu({ ...at, keyboard, opening, row: row.key, items: rowMenu(row) });
      if (!mine(row) || row.machine.online === false) return;
      const { machine, harness } = row.session;
      void needsSetUp(machine === store.thisMachine ? null : machine, programOf(harness)).then(
        (needed) => {
          if (!needed) return;
          const setUp: MenuEntry = {
            label: MCP_STR.install.setupCommand,
            icon: <Plug size={15} />,
            // Below everything else, so that nothing moves under the pointer.
            separatorBefore: true,
            onClick: () => go({ view: 'settings', section: 'mcp', machine }),
          };
          setMenu((now) =>
            now?.opening === opening ? { ...now, items: [...now.items, setUp] } : now,
          );
        },
      );
    };

    const spaceMenu = (space: Space): MenuEntry[] =>
      space.owner !== store.directory()?.me
        ? []
        : [
            { label: MENU.rename, onClick: () => setRenamingSpace(space) },
            {
              label: MENU.remove,
              danger: true,
              separatorBefore: true,
              onClick: () =>
                setConfirm({
                  title: AGENTS_STR.remove.title(space.name),
                  message: AGENTS_STR.remove.message,
                  confirmLabel: MENU.remove,
                  danger: true,
                  onConfirm: async () => {
                    // Its heading, where the table is grouped by space.
                    removingRow(`group ${space.id}`);
                    const removed = await store.cloud.call('DELETE spaces/:id', {
                      params: { id: space.id },
                    });
                    const now = placeNow.current;
                    if (removed.ok) {
                      if (
                        now.view === 'dashboard' &&
                        now.section === 'agents' &&
                        now.space === space.id
                      )
                        go({ view: 'dashboard', section: 'agents' });
                    } else
                      pushToast({
                        message: AGENTS_STR.remove.failed(space.name),
                        variant: 'error',
                      });
                  },
                }),
            },
          ];

    return {
      open,
      canMove: controls,
      canPlace: (row, space) => mine(row) && row.session.space !== space.id,
      canDrop: (row) => dragged !== null && canDirect(dragged, row.session),
      drop: (row) => {
        if (!dragged) return;
        setDragged(null);
        void moveUnder(dragged, row.session);
      },
      move: (row, to) => move(row, to),
      spaceMenu,
      dragged,
      drag: setDragged,
      renaming,
      renamed: (row, name) => {
        setRenaming(null);
        if (name)
          void change(
            row,
            { type: 'rename', name },
            (session) => session?.title === name,
            AGENTS_STR.renameAgentFailed(row.session.title),
          );
      },
      menu: openMenu,
      menuOn: menu?.trigger ? menu.row : null,
      overlays: (
        <>
          {menu && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}
          {confirm && (
            <ConfirmDialog
              // A question asked again is a new one, with the focus in it.
              key={JSON.stringify(confirm.viewers ?? [confirm.title, confirm.message])}
              state={confirm}
              // Confirming can ask again, and that one stays.
              onClose={() => setConfirm((now) => (now === confirm ? null : now))}
            />
          )}
          {renamingSpace && (
            <SpaceNameDialog space={renamingSpace} onClose={() => setRenamingSpace(null)} />
          )}
        </>
      ),
    };
  }, [
    store,
    go,
    share,
    moveAgent,
    endWithUnsavedText,
    menu,
    confirm,
    renaming,
    renamingSpace,
    dragged,
  ]);
}
