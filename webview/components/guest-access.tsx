import { useRef, useState } from 'react';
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
import { IconMore } from '../icons';
import type { ConfirmState } from './confirm-dialog';
import { ContextMenu, type MenuItem, type MenuState } from './context-menu';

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
        className="btn btn--sm"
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
      </button>
      {menu && <ContextMenu menu={menu} triggerRef={trigger} onClose={() => setMenu(null)} />}
    </>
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
        return (
          <div key={group.id ?? ''} className="connection-access__group">
            <div className="connection-access__space">
              <details open>
                <summary>
                  {group.name}{' '}
                  <small>
                    {grant
                      ? 'whole space, new sessions too'
                      : `${count} of ${group.sessions.length}`}
                  </small>
                </summary>
                <div className="connection-access__sessions">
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
                </div>
              </details>
              {group.id && (
                <LevelControl
                  name={group.name}
                  level={level}
                  disabled={disabled}
                  choices={accessItems(level, setSpace)}
                />
              )}
            </div>
          </div>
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
  const { row, spaceLevel, effective, inherited, current } = choice;
  const rename = { label: `Rename for ${name}…`, onClick: () => setRenaming(true) };
  return (
    <div className="connection-access__session">
      <div
        className="connection-access__session-row"
        onContextMenu={(e) => {
          if (disabled) return;
          e.preventDefault();
          setMenu({ x: e.clientX, y: e.clientY, items: [rename] });
        }}
      >
        <div className="connection-access__name">
          <bdi>{session.name}</bdi>
          {row?.label && <small>as “{row.label}”</small>}
          {pullOnly && <small>Reads messages only when it checks</small>}
          {filesBlocked && <small>Can’t send files: opened in your home folder</small>}
        </div>
        {inherited && <small>{current === 'inherit' ? labels[spaceLevel] : 'set here'}</small>}
        <LevelControl
          name={session.name}
          level={effective}
          disabled={disabled}
          choices={accessItems(
            current,
            (level) => {
              void run({
                method: 'shares.setSessionLevel',
                params: { linkId, sessionId: session.id, level },
              });
            },
            inherited,
          )}
        />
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
              items: [rename],
            })
          }
        >
          <IconMore size={14} />
        </button>
      </div>
      {renaming && (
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
            Rename for <bdi>{name}</bdi>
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
      )}
      {menu && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}
    </div>
  );
}
