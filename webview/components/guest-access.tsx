import { useRef, useState } from 'react';
import type { McpUiState } from '../../src/conduit-mcp/ui-types';
import { GUEST_LABEL_MAX } from '../../src/contracts/link-protocol';
import type {
  GuestAccessLevel,
  GuestSessionLevel,
  NetworkLinkView,
} from '../../src/contracts/network-state';
import { triggerMenu } from '../../src/menu-position';
import { type SpacesView, viewSpaceRows } from '../../src/sidebar-view';
import type { Project, Session } from '../../src/types';
import { IconMore } from '../icons';
import { guestNetworkCall } from '../network-store';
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
  sessions,
  spaces,
  spaceSort,
  mcp,
  disabled,
  onConfirm,
}: {
  link: NetworkLinkView & { trust: 'guest' };
  sessions: readonly Session[];
  spaces: readonly Project[];
  spaceSort: SpacesView['sort'];
  mcp: McpUiState | null;
  disabled: boolean;
  onConfirm: (state: ConfirmState) => void;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [renaming, setRenaming] = useState<string>();
  const [menu, setMenu] = useState<MenuState | null>(null);
  const { name, linkId, access } = link;
  const run = async (request: Parameters<typeof guestNetworkCall>[0]) => {
    if (pending) return;
    setPending(true);
    setError(undefined);
    const result = await guestNetworkCall(request);
    setPending(false);
    if (!result.ok) setError(result.message);
    return result.ok;
  };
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
  const locked = disabled || pending;
  return (
    <section className="link-page__section">
      <h2>
        <bdi>{name}</bdi> can reach
      </h2>
      <p>
        A shared agent can send <bdi>{name}</bdi> anything it can read.
      </p>
      {error && (
        <p className="modal__error" role="alert">
          {error}
        </p>
      )}
      {groups.map((group) => {
        const grant = access.spaceGrants.find((item) => item.spaceId === group.id);
        const level: GuestAccessLevel = grant ? (grant.tasks ? 'tasks' : 'message') : 'none';
        const count = group.sessions.filter(
          (session) => (access.effectiveLevels[session.id] ?? 'none') !== 'none',
        ).length;
        const setSpace = (next: GuestSessionLevel) => {
          if (!group.id || next === 'inherit' || (next === level && next !== 'none')) return;
          const spaceId = group.id;
          const apply = () =>
            void run({ method: 'shares.setSpaceLevel', params: { linkId, spaceId, level: next } });
          if (next !== 'none' && (level === 'none' || (level === 'message' && next === 'tasks'))) {
            onConfirm({
              title: `Give ${name} the whole “${group.name}” space?`,
              message: `${name} gets every session in it, including ones you start later. Those agents can send ${name} anything they can read.${next === 'tasks' ? ` ${name} can give them tasks.` : ''}`,
              confirmLabel: 'Give access',
              focusCancel: true,
              onConfirm: apply,
            });
          } else apply();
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
                  {group.sessions.map((session) => {
                    const row = access.sessionRows.find((item) => item.sessionId === session.id);
                    const effective = access.effectiveLevels[session.id] ?? 'none';
                    const explicit = row && row.level !== 'inherit';
                    const badge = mcp?.sessions[session.id];
                    const rename = {
                      label: `Rename for ${name}…`,
                      onClick: () => setRenaming(session.id),
                    };
                    return (
                      <div key={session.id} className="connection-access__session">
                        <div
                          className="connection-access__session-row"
                          onContextMenu={(e) => {
                            if (locked) return;
                            e.preventDefault();
                            setMenu({ x: e.clientX, y: e.clientY, items: [rename] });
                          }}
                        >
                          <div className="connection-access__name">
                            <bdi>{session.name}</bdi>
                            {row?.label && <small>as “{row.label}”</small>}
                            {(!badge || badge.gate === 'pull-only') && (
                              <small>Reads messages only when it checks</small>
                            )}
                            {access.guestAttachmentsBlockedAtHome[session.id] && (
                              <small>Can’t send files: opened in your home folder</small>
                            )}
                          </div>
                          {grant && <small>{explicit ? 'set here' : labels[level]}</small>}
                          <LevelControl
                            name={session.name}
                            level={effective}
                            disabled={locked}
                            choices={accessItems(
                              grant && !explicit ? 'inherit' : effective,
                              (next) => {
                                void run({
                                  method: 'shares.setSessionLevel',
                                  params: { linkId, sessionId: session.id, level: next },
                                });
                              },
                              !!grant,
                            )}
                          />
                          <button
                            type="button"
                            className="iconbtn iconbtn--sm"
                            aria-label={`Actions for ${session.name}`}
                            aria-haspopup="menu"
                            disabled={locked}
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
                        {renaming === session.id && (
                          <form
                            className="connection-access__rename"
                            onSubmit={async (e) => {
                              e.preventDefault();
                              const label =
                                String(new FormData(e.currentTarget).get('label') ?? '').trim() ||
                                null;
                              if (label === (row?.label ?? session.name)) {
                                setRenaming(undefined);
                                return;
                              }
                              if (
                                await run({
                                  method: 'shares.setLabel',
                                  params: { linkId, sessionId: session.id, label },
                                })
                              )
                                setRenaming(undefined);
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
                                disabled={locked}
                                onKeyDown={(e) => {
                                  if (e.key === 'Escape') {
                                    e.stopPropagation();
                                    setRenaming(undefined);
                                  }
                                }}
                              />
                            </label>
                            <small>
                              Only <bdi>{name}</bdi> sees this.
                            </small>
                          </form>
                        )}
                      </div>
                    );
                  })}
                </div>
              </details>
              {group.id && (
                <LevelControl
                  name={group.name}
                  level={level}
                  disabled={locked}
                  choices={accessItems(level, setSpace)}
                />
              )}
            </div>
          </div>
        );
      })}
      {menu && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}
    </section>
  );
}
