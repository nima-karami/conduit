import { among, parseTableView, record, savedViews } from '../table/saved-view';
import type { TableView } from '../table/table-view';
import { DEFAULT_VIEW, type SpaceView } from './agent-tree';
import { COLUMNS, type ColumnId, GROUPINGS, type GroupId } from './table-model';

/** How one page lists its agents: the table's way, and the phone list's. */
interface PageView extends TableView<ColumnId, GroupId> {
  readonly list: SpaceView;
}

const DEFAULT_PAGE_VIEW: PageView = {
  sort: { column: 'active', reversed: false },
  group: 'none',
  hidden: ['program'],
  list: DEFAULT_VIEW,
};
const LIST_SORTS: readonly SpaceView['sort'][] = ['recent', 'needs-you', 'name'];
const LIST_GROUPS: readonly SpaceView['group'][] = ['lead', 'machine', 'person', 'state', 'none'];

function parseView(raw: unknown): PageView {
  const table = parseTableView(raw, COLUMNS, GROUPINGS);
  const { sort, group } = record(record(raw).list);
  if (!table || !among(LIST_SORTS, sort) || !among(LIST_GROUPS, group)) return DEFAULT_PAGE_VIEW;
  return { ...table, list: { sort, group } };
}

// Kept on this device and not in `preferences`: released servers refuse a value they don't know.
export const usePageView = savedViews('conduit.agents.view', parseView);
