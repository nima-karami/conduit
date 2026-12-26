import type { Filter } from '../shell/seams';

/** Offers only what is there to choose between, and keeps whatever is picked so it can be cleared. */
export function pickedFilter<Query extends { picked: Readonly<Record<string, readonly string[]>> }>(
  offered: readonly Omit<Filter['groups'][number], 'picked'>[],
  query: Query,
  change: (query: Query) => void,
): Filter {
  const groups = offered.map((group) => ({ ...group, picked: query.picked[group.id] ?? [] }));
  return {
    groups: groups.filter(({ options, picked }) => options.length > 1 || picked.length > 0),
    change: (group, picked) => change({ ...query, picked: { ...query.picked, [group]: picked } }),
    clear: () => change({ ...query, picked: {} }),
  };
}
