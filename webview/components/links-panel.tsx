import { useId, useRef, useState } from 'react';
import type { MachineError, MachineView } from '../../src/contracts/machines';
import type { NetworkLinkView, NetworkPairingView } from '../../src/contracts/network-state';
import { triggerMenu } from '../../src/menu-position';
import { IconMore, IconPlus, IconSearch } from '../icons';
import { MACHINES_STR } from '../machines-strings';
import type { ViewMenuModel } from '../sidebar-view-menu';
import { ContextMenu, type MenuItem, type MenuState } from './context-menu';
import { ViewMenu } from './view-menu';

export type MachineAction = 'connect' | 'retry' | 'disconnect' | 'remove' | 'copyFix';
export type Connection =
  | { kind: 'person'; id: string; name: string; link: NetworkLinkView & { trust: 'guest' } }
  | { kind: 'machine'; id: string; name: string; machine: MachineView; error?: MachineError };

export function linkOfflineSince(since: string | null): string {
  return since
    ? `Offline since ${new Date(since).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
    : 'Offline';
}

export function connectionStatus(connection: Connection) {
  const { name } = connection;
  const state = connection.kind === 'person' ? connection.link.state : connection.machine.state;
  if (connection.kind === 'machine' && connection.error?.code === 'ssh_needs_person') {
    return {
      word: 'needs you',
      tone: 'needs',
      label: MACHINES_STR.needsYou(name, connection.error.detail.reason ?? ''),
    };
  }
  const since = connection.kind === 'person' ? connection.link.since : connection.machine.last_seen;
  switch (state) {
    case 'up':
      return { word: '', tone: 'up', label: `${name}, connected` };
    case 'degraded':
      return { word: 'slow', tone: 'needs', label: `${name}, slow connection` };
    case 'down':
      return {
        word: 'offline',
        tone: 'offline',
        label: `${name}, ${linkOfflineSince(since).replace(/^Offline/, 'offline')}`,
      };
    case 'disabled':
      return { word: 'disconnected', tone: 'offline', label: `${name}, disconnected` };
    case 'incompatible':
      return { word: 'update', tone: 'failed', label: `${name}, needs a Conduit update` };
    case 'identity-changed':
      return { word: 'identity changed', tone: 'failed', label: `${name}, its identity changed` };
    case 'revoked':
      return { word: 'removed you', tone: 'failed', label: `${name} removed this connection` };
    default:
      return { word: 'connecting', tone: 'pending', label: `${name}, connecting` };
  }
}

export function ConnectionTile({
  kind,
  name,
}: {
  kind: Connection['kind'] | 'invite';
  name: string;
}) {
  return (
    <span className="connection-tile" data-kind={kind} aria-hidden="true">
      {kind === 'machine' ? (
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor">
          <rect x="2" y="2.5" width="12" height="8" rx="1" />
          <path d="M8 10.5v3m-3 0h6" />
        </svg>
      ) : kind === 'invite' ? (
        '?'
      ) : (
        Array.from(name)[0]?.toLocaleUpperCase()
      )}
    </span>
  );
}

type Sort = 'online' | 'name';
type Show = 'everyone' | 'people' | 'machines';
const VIEW_KEY = 'conduit.connectionsView';

export function LinksPanel({
  connections,
  pending,
  onAdd,
  onOpen,
  onResume,
  getMenu,
}: {
  connections: readonly Connection[];
  pending: readonly NetworkPairingView[];
  onAdd: () => void;
  onOpen: (connection: Connection) => void;
  onResume: (pairingId: string) => void;
  getMenu: (connection: Connection) => MenuItem[];
}) {
  const id = useId();
  const searchRef = useRef<HTMLButtonElement>(null);
  const [search, setSearch] = useState(false);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<Sort>(() =>
    localStorage.getItem(`${VIEW_KEY}.sort`) === 'name' ? 'name' : 'online',
  );
  const [show, setShow] = useState<Show>(() => {
    const saved = localStorage.getItem(`${VIEW_KEY}.show`);
    return saved === 'people' || saved === 'machines' ? saved : 'everyone';
  });
  const [focusId, setFocusId] = useState<string>();
  const [menu, setMenu] = useState<MenuState | null>(null);
  const updateSort = (next: Sort) => {
    setSort(next);
    localStorage.setItem(`${VIEW_KEY}.sort`, next);
  };
  const updateShow = (next: Show) => {
    setShow(next);
    localStorage.setItem(`${VIEW_KEY}.show`, next);
  };
  const model: ViewMenuModel = {
    reset:
      sort === 'online' && show === 'everyone'
        ? null
        : () => {
            updateSort('online');
            updateShow('everyone');
          },
    sections: [
      {
        id: 'sort',
        label: 'Sort',
        kind: 'radio',
        options: (['online', 'name'] as const).map((value) => ({
          id: value,
          label: value === 'online' ? 'Online first' : 'Name',
          checked: sort === value,
          onSelect: () => updateSort(value),
        })),
      },
      {
        id: 'show',
        label: 'Show',
        kind: 'radio',
        options: (['everyone', 'people', 'machines'] as const).map((value) => ({
          id: value,
          label: { everyone: 'Everyone', people: 'People', machines: 'My machines' }[value],
          checked: show === value,
          onSelect: () => updateShow(value),
        })),
      },
    ],
  };
  const matches = (name: string) =>
    name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());
  const rows = connections
    .filter(
      (c) =>
        (show === 'everyone' || (show === 'people') === (c.kind === 'person')) && matches(c.name),
    )
    .map((c) => ({ ...c, status: connectionStatus(c) }))
    .sort(
      (a, b) =>
        (sort === 'online' ? Number(b.status.tone === 'up') - Number(a.status.tone === 'up') : 0) ||
        a.name.localeCompare(b.name),
    );
  const invites = show !== 'machines' && matches('Invite') ? pending : [];
  const ids = [...rows.map((row) => row.id), ...invites.map((invite) => invite.pairingId)];
  const tabId = focusId && ids.includes(focusId) ? focusId : ids[0];

  return (
    <section className="sidebar__links" aria-labelledby={id}>
      <div className="panel-head">
        <span className="panel-title" id={id}>
          Links
        </span>
        <div className="panel-head__actions">
          <button
            ref={searchRef}
            type="button"
            className="iconbtn iconbtn--sm"
            aria-label="Search links"
            title="Search links"
            aria-expanded={search}
            onClick={() => {
              if (search) setQuery('');
              setSearch(!search);
            }}
          >
            <IconSearch size={14} />
          </button>
          <button
            type="button"
            className="iconbtn iconbtn--sm"
            aria-label="Add link"
            title="Add link"
            onClick={onAdd}
          >
            <IconPlus size={15} />
          </button>
          <ViewMenu label="Links view" model={model} />
        </div>
      </div>
      {search && (
        <div className="sessbar">
          <div className="searchbox">
            <IconSearch size={14} />
            <input
              className="sessbar__filter"
              placeholder="Filter links"
              aria-label="Filter links"
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Escape') return;
                e.stopPropagation();
                setQuery('');
                setSearch(false);
                searchRef.current?.focus();
              }}
            />
          </div>
        </div>
      )}
      <div
        className="links-list"
        role="tree"
        aria-label="Links"
        onKeyDown={(e) => {
          const row = e.target;
          if (!(row instanceof HTMLElement) || row.getAttribute('role') !== 'treeitem') return;
          const items = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="treeitem"]')];
          const at = items.indexOf(row);
          const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: items.length - 1 }[
            e.key
          ];
          if (next === undefined) return;
          e.preventDefault();
          items[next]?.focus();
        }}
      >
        {rows.map((connection) => {
          const { id: rowId, kind, name, status } = connection;
          const openMenu = (element: HTMLElement, keyboard: boolean) =>
            setMenu({
              ...triggerMenu(element.getBoundingClientRect()),
              keyboard,
              items: getMenu(connection),
            });
          return (
            <div
              key={rowId}
              className="space connection-row"
              role="treeitem"
              aria-label={status.label}
              title={status.label}
              tabIndex={tabId === rowId ? 0 : -1}
              onFocus={() => setFocusId(rowId)}
              onClick={() => onOpen(connection)}
              onContextMenu={(e) => {
                e.preventDefault();
                setMenu({ x: e.clientX, y: e.clientY, items: getMenu(connection) });
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onOpen(connection);
                } else if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
                  e.preventDefault();
                  openMenu(e.currentTarget, true);
                }
              }}
            >
              <ConnectionTile kind={kind} name={name} />
              <bdi className="connection-row__name">{name}</bdi>
              <span className="connection-status" data-tone={status.tone}>
                {status.word}
              </span>
              <button
                type="button"
                className="iconbtn iconbtn--sm connection-row__menu"
                tabIndex={-1}
                aria-label={MACHINES_STR.rowMenu(name)}
                aria-haspopup="menu"
                onClick={(e) => {
                  e.stopPropagation();
                  openMenu(e.currentTarget, e.detail === 0);
                }}
                onKeyDown={(e) => e.stopPropagation()}
              >
                <IconMore size={14} />
              </button>
            </div>
          );
        })}
        {invites.map((invite) => (
          <button
            type="button"
            className="space connection-row"
            role="treeitem"
            key={invite.pairingId}
            tabIndex={tabId === invite.pairingId ? 0 : -1}
            onFocus={() => setFocusId(invite.pairingId)}
            onClick={() => onResume(invite.pairingId)}
          >
            <ConnectionTile kind="invite" name="Invite" />
            <span className="connection-row__name">Invite</span>
            <span
              className="connection-status"
              data-tone={invite.state === 'showing-code' ? 'pending' : 'needs'}
            >
              {invite.state === 'showing-code' ? 'waiting' : 'compare words'}
            </span>
          </button>
        ))}
        {ids.length === 0 &&
          (query ? (
            <div className="spaces__hint">
              No links match “{query}”
              <button type="button" className="btn btn--sm" onClick={() => setQuery('')}>
                Clear filter
              </button>
            </div>
          ) : connections.length === 0 ? (
            <button
              type="button"
              className="space connection-row connection-row--empty"
              onClick={onAdd}
            >
              Link a machine or person…
            </button>
          ) : null)}
      </div>
      {menu && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}
    </section>
  );
}
