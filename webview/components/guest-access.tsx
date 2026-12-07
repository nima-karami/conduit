import { type ReactNode, useId, useRef, useState } from 'react';
import type { McpUiState } from '../../src/conduit-mcp/ui-types';
import { GUEST_LABEL_MAX } from '../../src/contracts/link-protocol';
import type {
  GuestAccessLevel,
  GuestAccessView,
  GuestSessionLevel,
  NetworkLinkView,
} from '../../src/contracts/network-state';
import { triggerMenu } from '../../src/menu-position';
import type { GuestNetworkRequest, GuestNetworkResult } from '../../src/protocol';
import { type SpacesView, viewSpaceRows } from '../../src/sidebar-view';
import type { Project, Session } from '../../src/types';
import { IconChevron, IconChevronDown, IconMore } from '../icons';
import type { ConfirmState } from './confirm-dialog';
import { ContextMenu, type MenuEntry, type MenuItem, type MenuState } from './context-menu';

const levels: readonly GuestAccessLevel[] = ['none', 'message', 'tasks'];
const labels: Record<GuestSessionLevel, string> = {
  none: 'No access',
  message: 'Can message',
  tasks: 'Can give tasks',
  inherit: 'Same as space',
};
const details: Partial<Record<GuestSessionLevel, string>> = {
  message: 'The agent asks you before acting',
  tasks: 'The agent may act on requests',
};

export function sessionChoice(access: GuestAccessView, sessionId: string, spaceId?: string) {
  const row = access.sessionRows.find((item) => item.sessionId === sessionId);
  const spaceLevel = spaceId ? (access.spaceLevels[spaceId] ?? 'none') : 'none';
  const effective = access.effectiveLevels[sessionId] ?? 'none';
  const inherited = spaceLevel !== 'none';
  const current: GuestSessionLevel =
    inherited && (!row || row.level === 'inherit') ? 'inherit' : effective;
  return { row, spaceLevel, effective, inherited, current };
}

export function accessItems(
  current: GuestSessionLevel,
  onChange: (level: GuestSessionLevel) => void,
  inherited = false,
): MenuItem[] {
  const options: readonly GuestSessionLevel[] = inherited ? [...levels, 'inherit'] : levels;
  return options.map((level) => ({
    label: labels[level],
    detail: details[level],
    radio: true,
    checked: current === level,
    onClick: () => onChange(level),
  }));
}

function LevelControl({
  name,
  level,
  choices,
  disabled,
}: {
  name: string;
  level: GuestAccessLevel;
  choices: MenuItem[];
  disabled: boolean;
}) {
  const [menu, setMenu] = useState<MenuState | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="access-level"
        data-granted={level !== 'none' ? '' : undefined}
        aria-haspopup="menu"
        aria-expanded={!!menu}
        aria-label={`Access to ${name}: ${labels[level]}`}
        disabled={disabled}
        onClick={(e) =>
          setMenu(
            menu
              ? null
              : {
                  ...triggerMenu(e.currentTarget.getBoundingClientRect()),
                  keyboard: e.detail === 0,
                  items: choices,
                },
          )
        }
      >
        {labels[level]}
        <IconChevronDown size={12} />
      </button>
      {menu && <ContextMenu menu={menu} triggerRef={trigger} onClose={() => setMenu(null)} />}
    </>
  );
}

function AccessGroup({
  label,
  levelControl,
  children,
}: {
  label: ReactNode;
  levelControl?: ReactNode;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(true);
  const id = useId();
  return (
    <div className="connection-access__space" data-open={open ? '' : undefined}>
      <div className="connection-access__group-head">
        <button
          type="button"
          className="connection-access__group-toggle"
          aria-controls={id}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <IconChevron size={13} className="disclosure__chevron" />
          <span>{label}</span>
        </button>
        {levelControl}
      </div>
      <div id={id} hidden={!open} className="connection-access__sessions">
        {open && children}
      </div>
    </div>
  );
}

export function GuestAccess({
  link,
  access,
  sessions,
  spaces,
  spaceSort,
  mcp,
  disabled,
  run,
  onConfirm,
}: {
  link: Pick<NetworkLinkView, 'name' | 'linkId'>;
  access: GuestAccessView;
  sessions: readonly Session[];
  spaces: readonly Project[];
  spaceSort: SpacesView['sort'];
  mcp: McpUiState | null;
  disabled: boolean;
  run: (request: GuestNetworkRequest) => Promise<GuestNetworkResult>;
  onConfirm: (state: ConfirmState) => void;
}) {
  const { name, linkId } = link;
  const rows = [...spaces]
    .sort((a, b) => a.order - b.order)
    .map((space) => ({
      id: space.id,
      key: space.id,
      projectId: space.id,
      name: space.name,
      count: 0,
      sessions: sessions.filter((session) => session.projectId === space.id),
    }));
  const groups = [
    ...viewSpaceRows(rows, { sort: spaceSort, hideEmpty: false }, { sessions, selectedKey: '' }),
    {
      id: null,
      name: 'No space',
      sessions: sessions.filter((session) => !rows.some((row) => row.id === session.projectId)),
    },
  ];

  return (
    <section className="link-page__section">
      <h2>
        <bdi>{name}</bdi> can reach
      </h2>
      <p>
        A shared agent can send <bdi>{name}</bdi> anything it can read.
      </p>
      {groups.map((group) => {
        if (!group.id && group.sessions.length === 0) return null;
        const level = group.id ? (access.spaceLevels[group.id] ?? 'none') : 'none';
        const grant = level !== 'none';
        const count = group.sessions.filter(
          (session) => (access.effectiveLevels[session.id] ?? 'none') !== 'none',
        ).length;
        const setSpace = async (next: GuestSessionLevel) => {
          if (!group.id || next === 'inherit') return;
          const spaceId = group.id;
          const apply = (confirmed: boolean) =>
            run({
              method: 'shares.setSpaceLevel',
              params: { linkId, spaceId, level: next, confirmed },
            });
          const result = await apply(false);
          if (result.ok || result.reason !== 'needs_confirmation') return;
          onConfirm({
            title: `Give ${name} the whole “${group.name}” space?`,
            message: `${name} gets every session in it, including ones you start later. Those agents can send ${name} anything they can read.${next === 'tasks' ? ` ${name} can give them tasks.` : ''}`,
            confirmLabel: 'Give access',
            focusCancel: true,
            onConfirm: () => void apply(true),
          });
        };
        const summary = grant
          ? 'whole space, new sessions too'
          : count > 0 && count < group.sessions.length
            ? `${count} of ${group.sessions.length}`
            : '';
        return (
          <AccessGroup
            key={group.id ?? ''}
            label={
              <>
                {group.name}
                {summary && <small>{summary}</small>}
              </>
            }
            levelControl={
              group.id && (
                <LevelControl
                  name={group.name}
                  level={level}
                  disabled={disabled}
                  choices={accessItems(level, setSpace)}
                />
              )
            }
          >
            {group.sessions.map((session) => (
              <SessionAccessRow
                key={session.id}
                session={session}
                name={name}
                linkId={linkId}
                choice={sessionChoice(access, session.id, group.id ?? undefined)}
                pullOnly={
                  !mcp?.sessions[session.id] || mcp.sessions[session.id].gate === 'pull-only'
                }
                filesBlocked={access.guestAttachmentsBlockedAtHome[session.id] === true}
                disabled={disabled}
                run={run}
              />
            ))}
          </AccessGroup>
        );
      })}
    </section>
  );
}

function SessionAccessRow({
  session,
  name,
  linkId,
  choice,
  pullOnly,
  filesBlocked,
  disabled,
  run,
}: {
  session: Session;
  name: string;
  linkId: string;
  choice: ReturnType<typeof sessionChoice>;
  pullOnly: boolean;
  filesBlocked: boolean;
  disabled: boolean;
  run: (request: GuestNetworkRequest) => Promise<GuestNetworkResult>;
}) {
  const [renaming, setRenaming] = useState(false);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const { row, effective, inherited, current } = choice;
  const rename = { label: `Rename for ${name}…`, onClick: () => setRenaming(true) };
  const choices = accessItems(
    current,
    (level) => {
      void run({
        method: 'shares.setSessionLevel',
        params: { linkId, sessionId: session.id, level },
      });
    },
    inherited,
  );
  const actions: MenuEntry[] =
    current === 'inherit'
      ? [{ label: `Access to ${session.name}`, submenu: () => choices }, rename]
      : [rename];
  return (
    <div className="connection-access__session">
      <div
        className="connection-access__session-row"
        onContextMenu={(e) => {
          if (disabled) return;
          e.preventDefault();
          setMenu({ x: e.clientX, y: e.clientY, items: actions });
        }}
      >
        {renaming ? (
          <form
            className="connection-access__rename"
            onSubmit={async (e) => {
              e.preventDefault();
              const label = String(new FormData(e.currentTarget).get('label') ?? '').trim() || null;
              if (
                label === (row?.label ?? null) ||
                (
                  await run({
                    method: 'shares.setLabel',
                    params: { linkId, sessionId: session.id, label },
                  })
                ).ok
              )
                setRenaming(false);
            }}
          >
            <label>
              <span>
                Rename for <bdi>{name}</bdi>
              </span>
              <input
                className="modal__input"
                name="label"
                autoFocus
                maxLength={GUEST_LABEL_MAX}
                defaultValue={row?.label ?? session.name}
                disabled={disabled}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.stopPropagation();
                    setRenaming(false);
                  }
                }}
              />
            </label>
            <small>
              Only <bdi>{name}</bdi> sees this.
            </small>
          </form>
        ) : (
          <div
            className="connection-access__name"
            data-private={effective === 'none' ? '' : undefined}
          >
            <bdi>{session.name}</bdi>
            {row?.label && <small>as “{row.label}”</small>}
            {pullOnly && <small>Reads messages only when it checks</small>}
            {inherited && current !== 'inherit' && <small>Set here</small>}
            {filesBlocked && <small>Can’t send files: opened in your home folder</small>}
          </div>
        )}
        {current === 'inherit' ? (
          <small className="connection-access__inherited">{labels[effective]} · from space</small>
        ) : (
          <LevelControl
            name={session.name}
            level={effective}
            disabled={disabled}
            choices={choices}
          />
        )}
        <button
          type="button"
          className="iconbtn iconbtn--sm"
          aria-label={`Actions for ${session.name}`}
          aria-haspopup="menu"
          disabled={disabled}
          onClick={(e) =>
            setMenu({
              ...triggerMenu(e.currentTarget.getBoundingClientRect()),
              keyboard: e.detail === 0,
              items: actions,
            })
          }
        >
          <IconMore size={14} />
        </button>
      </div>
      {menu && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}
    </div>
  );
}
