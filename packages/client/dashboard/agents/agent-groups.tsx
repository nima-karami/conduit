import { type DragEvent, useState } from 'react';
import { useMenuButton } from '../../components/menu-button';
import { IconMore, IconPlus } from '../../icons';
import { useDialogs, useNavigation } from '../../shell/seams';
import type { AgentActions } from './agent-actions';
import { AgentList } from './agent-list';
import type { AgentGroup, Space } from './agent-tree';
import { AGENTS_STR } from './agents-strings';

export function AgentBlocks({ group, actions }: { group: AgentGroup; actions: AgentActions }) {
  const name = group.space?.name ?? AGENTS_STR.noSpace;
  return group.blocks.map(({ id, label, rows }) => (
    <div key={id}>
      {label !== null && <h3 className="agents-page__block">{label}</h3>}
      <AgentList
        label={label === null ? AGENTS_STR.space(name) : `${AGENTS_STR.space(name)}, ${label}`}
        rows={rows}
        actions={actions}
      />
    </div>
  ));
}

export function NewAgentIn({ space }: { space: Space }) {
  const { newAgent } = useDialogs();
  const label = AGENTS_STR.newAgentIn(space.name);
  return (
    <button
      type="button"
      className="iconbtn"
      title={label}
      aria-label={label}
      onClick={() => newAgent({ space: space.id })}
    >
      <IconPlus size={16} />
    </button>
  );
}

export function SpaceMenu({ space, actions }: { space: Space; actions: AgentActions }) {
  const { share } = useDialogs();
  const own = actions.spaceMenu(space);
  // Who may change a space may share it.
  const items = own.length
    ? [
        { label: AGENTS_STR.menu.share, onClick: () => share({ kind: 'space', id: space.id }) },
        ...own,
      ]
    : own;
  const { pressed, menu } = useMenuButton(() => items);
  if (items.length === 0) return null;
  const label = AGENTS_STR.menu.more(space.name);
  return (
    <>
      <button {...pressed} type="button" className="iconbtn" title={label} aria-label={label}>
        <IconMore size={16} />
      </button>
      {menu}
    </>
  );
}

function Group({ group, actions }: { group: AgentGroup; actions: AgentActions }) {
  const { space } = group;
  const { go } = useNavigation();
  const [over, setOver] = useState(false);
  const name = space?.name ?? AGENTS_STR.noSpace;
  const { dragged } = actions;
  const takes = space !== null && dragged !== null && actions.canPlace(dragged, space);
  return (
    <section
      className="agents-page__group"
      aria-label={name}
      data-drop={(takes && over) || undefined}
      onDragOver={(e: DragEvent) => {
        // An agent under the pointer takes it as its subagent.
        if (e.defaultPrevented) return setOver(false);
        if (!takes) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        setOver(true);
      }}
      onDragLeave={(e: DragEvent) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(e: DragEvent) => {
        setOver(false);
        if (!takes || e.defaultPrevented) return;
        e.preventDefault();
        actions.drag(null);
        actions.move(dragged, space);
      }}
    >
      <div className="agents-page__space">
        <h2>
          {space ? (
            <button
              type="button"
              className="agents-page__space-name"
              onClick={() => go({ view: 'dashboard', section: 'agents', space: space.id })}
            >
              <span>{name}</span>
            </button>
          ) : (
            <span className="agents-page__space-name">{name}</span>
          )}
        </h2>
      </div>
      {group.count > 0 && <AgentBlocks group={group} actions={actions} />}
    </section>
  );
}

/** A phone's list: every agent, under its space. */
export function AgentGroups({
  groups,
  actions,
}: {
  groups: readonly AgentGroup[];
  actions: AgentActions;
}) {
  return (
    <div className="agents-page">
      {groups.map((group) => (
        <Group key={group.space?.id ?? ''} group={group} actions={actions} />
      ))}
    </div>
  );
}
