import { UserPlus } from 'lucide-react';
import { type DragEvent, useState } from 'react';
import { useMenuButton } from '../../components/menu-button';
import { PersonMark } from '../../components/person-mark';
import { IconMore, IconPlus } from '../../icons';
import { useDialogs, useDirectory, useNavigation } from '../../shell/seams';
import { useWindowSize } from '../../shell/window-size';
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

function SpaceMenu({ space, actions }: { space: Space; actions: AgentActions }) {
  const items = actions.spaceMenu(space);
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
  const { share } = useDialogs();
  const me = useDirectory()?.me;
  const phone = useWindowSize() === 'phone';
  const known = useDirectory()?.people ?? [];
  const [over, setOver] = useState(false);
  const name = space?.name ?? AGENTS_STR.noSpace;
  const { dragged } = actions;
  const takes = space !== null && dragged !== null && actions.canPlace(dragged, space);
  const people = space ? [...new Set([space.owner, ...space.people])] : [];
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
        {!phone && space && (
          <>
            {/* Ahead of the people, so that nothing moves when they show. */}
            <span className="agents-page__tools">
              {space.owner === me && (
                <button
                  type="button"
                  className="iconbtn"
                  title={AGENTS_STR.shareSpace(name)}
                  aria-label={AGENTS_STR.shareSpace(name)}
                  onClick={() => share({ kind: 'space', id: space.id })}
                >
                  <UserPlus size={16} aria-hidden />
                </button>
              )}
              <NewAgentIn space={space} />
              <SpaceMenu space={space} actions={actions} />
            </span>
            <span className="agents-page__people">
              {people.map((id) => {
                const person = known.find((entry) => entry.id === id);
                return person && <PersonMark key={id} person={person} />;
              })}
            </span>
          </>
        )}
      </div>
      {group.count > 0 && <AgentBlocks group={group} actions={actions} />}
    </section>
  );
}

/** Every agent, under its space. */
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
