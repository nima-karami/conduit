import type { Directory } from '@conduit/protocol/network/directory';
import { SECTIONS } from '../dashboard/sections';
import { IconSearch } from '../icons';
import '../motion/gliding-field.css';
import { CHROME_STR } from './chrome-strings';
import type { ViewPlace } from './seams';
import './location.css';

/** Null: nothing is picked in Editor. */
export type Where = {
  readonly root?: string;
  readonly parent?: string;
  readonly name: string;
} | null;

function inside(place: Extract<ViewPlace, { view: 'dashboard' }>, directory: Directory | null) {
  switch (place.section) {
    case 'agents':
      return directory?.spaces.find(({ id }) => id === place.space)?.name;
    case 'machines':
      return directory?.machines.find(({ id }) => id === place.machine)?.name;
    case 'people': {
      const { page } = place;
      return typeof page === 'object'
        ? directory?.people.find(({ id }) => id === page.person)?.name
        : page && CHROME_STR.page[page];
    }
    case 'library':
      return place.page && CHROME_STR.page[place.page];
  }
}

export function whereIs(
  place: ViewPlace,
  directory: Directory | null,
  agent: Where,
  /** Settings is open; the name of its page, once it has said which. */
  settings: boolean | string | { page: string; detail?: string } = false,
): Where {
  // Settings lie over both views and are no place of their own.
  if (typeof settings === 'object') {
    return settings.detail
      ? { root: CHROME_STR.settingsItem, parent: settings.page, name: settings.detail }
      : { parent: CHROME_STR.settingsItem, name: settings.page };
  }
  if (typeof settings === 'string') return { parent: CHROME_STR.settingsItem, name: settings };
  if (settings) return { name: CHROME_STR.settingsItem };
  if (place.view === 'editor') return agent;
  const section = SECTIONS.find(({ id }) => id === place.section)?.label ?? '';
  const name = inside(place, directory);
  return name === undefined ? { name: section } : { parent: section, name };
}

/** Where you are. It is also the way to search everything (UX §5, App bar). */
export function Location({
  where,
  hint,
  keyshortcuts,
  onSearch,
}: {
  where: Where;
  /** The search shortcut for display. */
  hint: string | undefined;
  keyshortcuts: string | undefined;
  onSearch: () => void;
}) {
  const path = where && [where.root, where.parent, where.name].filter(Boolean).join(' / ');
  return (
    <button
      type="button"
      className="location omnibar gliding-field"
      onClick={onSearch}
      title={hint ? `${CHROME_STR.search} (${hint})` : CHROME_STR.search}
      aria-label={path ? `${path}, ${CHROME_STR.search}` : CHROME_STR.search}
      aria-keyshortcuts={keyshortcuts}
    >
      <span className="location__path" data-glide="words">
        {where?.root && (
          <>
            <bdi className="location__parent">{where.root}</bdi>
            <span className="location__slash">/</span>
          </>
        )}
        {where?.parent && (
          <>
            <bdi className="location__parent">{where.parent}</bdi>
            <span className="location__slash">/</span>
          </>
        )}
        {where ? (
          <bdi className="location__name">{where.name}</bdi>
        ) : (
          <span className="omnibar__placeholder">{CHROME_STR.searchPlaceholder}</span>
        )}
      </span>
      <IconSearch size={14} className="omnibar__icon gliding-field__end" />
    </button>
  );
}
