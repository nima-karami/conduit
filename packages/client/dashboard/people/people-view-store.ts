import { parseTableView, savedViews } from '../table/saved-view';
import type { TableView } from '../table/table-view';
import { ACTIVITY_COLUMNS, ACTIVITY_GROUPS } from './activity-model';
import { PEOPLE_COLUMNS, PEOPLE_GROUPS } from './people-model';
import { ROLE_COLUMNS, ROLE_GROUPS } from './roles-model';

/** Each tab's way of looking at its table, kept on this device. */
function stored<C extends string, G extends string>(
  key: string,
  columns: readonly C[],
  groups: readonly G[],
  fallback: TableView<C, G>,
) {
  const use = savedViews(key, (raw) => parseTableView(raw, columns, groups) ?? fallback);
  return () => use('all');
}

export const usePeopleView = stored('conduit.people.view', PEOPLE_COLUMNS, PEOPLE_GROUPS, {
  sort: { column: 'seen', reversed: false },
  group: 'none',
  hidden: [],
});
export const useRolesView = stored('conduit.roles.view', ROLE_COLUMNS, ROLE_GROUPS, {
  sort: { column: 'people', reversed: false },
  group: 'none',
  hidden: [],
});
export const useActivityView = stored('conduit.activity.view', ACTIVITY_COLUMNS, ACTIVITY_GROUPS, {
  sort: { column: 'when', reversed: false },
  group: 'none',
  hidden: [],
});
