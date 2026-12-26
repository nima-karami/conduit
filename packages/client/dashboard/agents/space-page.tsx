import { Book, File } from 'lucide-react';
import { PersonMark } from '../../components/person-mark';
import { DashPanel, rectOf } from '../../shell/dashboard-panel';
import { useDirectory, useNavigation } from '../../shell/seams';
import { useWindowSize } from '../../shell/window-size';
import type { AgentActions } from './agent-actions';
import { AgentBlocks, NewAgentIn } from './agent-groups';
import type { AgentGroup, Space } from './agent-tree';
import { AGENTS_STR } from './agents-strings';
import type { SpaceItem } from './space-library';

export interface SpaceLibrary {
  /** Null while it loads. */
  readonly items: readonly SpaceItem[] | null;
  readonly failed: boolean;
  retry(): void;
}

const fromPlace = rectOf('.dash__nav [aria-current]');

function LibraryItems({ items, library }: { items: readonly SpaceItem[]; library: SpaceLibrary }) {
  const { go } = useNavigation();
  if (!library.failed && items.length === 0) return null;
  return (
    <DashPanel
      as="section"
      surface="col-1"
      from={fromPlace}
      className="agents-page__side-panel"
      aria-label={AGENTS_STR.library}
    >
      <h2 className="agents-page__head">{AGENTS_STR.library}</h2>
      {library.failed ? (
        <p className="agents-page__problem" role="alert">
          {AGENTS_STR.libraryFailed}
          <button type="button" className="btn btn--sm" onClick={library.retry}>
            {AGENTS_STR.tryAgain}
          </button>
        </p>
      ) : (
        <ul className="agents-page__side">
          {items.map((item) => (
            <li key={item.path}>
              <button
                type="button"
                className="agents-page__item"
                title={item.path}
                onClick={() => go({ view: 'dashboard', section: 'library' })}
              >
                {item.kind === 'skill' ? (
                  <Book size={15} aria-hidden />
                ) : (
                  <File size={15} aria-hidden />
                )}
                <span>{item.name}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </DashPanel>
  );
}

/** A space's agents beside its Library and its people. */
export function SpacePage({
  space,
  group,
  items,
  library,
  actions,
}: {
  space: Space;
  group: AgentGroup | undefined;
  items: readonly SpaceItem[];
  library: SpaceLibrary;
  actions: AgentActions;
}) {
  const phone = useWindowSize() === 'phone';
  const { go } = useNavigation();
  const known = useDirectory()?.people ?? [];
  const people = [...new Set([space.owner, ...space.people])].flatMap(
    (id) => known.find((person) => person.id === id) ?? [],
  );
  return (
    <div className="agents-page agents-page--space">
      <DashPanel
        as="section"
        surface="col-0"
        from={fromPlace}
        className="agents-page__column"
        aria-label={AGENTS_STR.title}
      >
        <div className="agents-page__head">
          <h2>{AGENTS_STR.title}</h2>
          {!phone && <NewAgentIn space={space} />}
        </div>
        {group && group.count > 0 ? (
          <AgentBlocks group={group} actions={actions} />
        ) : (
          <p className="agents-page__none">{AGENTS_STR.noAgentsIn(space.name)}</p>
        )}
      </DashPanel>
      <div className="agents-page__aside">
        <LibraryItems items={items} library={library} />
        {/* On a phone the page's header has them already (NT6_02). */}
        {!phone && (
          <DashPanel
            as="section"
            surface="col-2"
            from={fromPlace}
            className="agents-page__side-panel"
            aria-label={AGENTS_STR.people}
          >
            <h2 className="agents-page__head">{AGENTS_STR.people}</h2>
            <ul className="agents-page__side">
              {people.map((person) => (
                <li key={person.id}>
                  <button
                    type="button"
                    className="agents-page__item"
                    onClick={() =>
                      go({ view: 'dashboard', section: 'people', page: { person: person.id } })
                    }
                  >
                    <PersonMark person={person} decorative />
                    <span>{person.name}</span>
                  </button>
                </li>
              ))}
            </ul>
          </DashPanel>
        )}
      </div>
    </div>
  );
}
