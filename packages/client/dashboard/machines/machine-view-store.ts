import { parseTableView, savedViews } from '../table/saved-view';
import type { TableView } from '../table/table-view';
import { COLUMNS, type ColumnId, GROUPINGS, type GroupId } from './machine-table-model';

const DEFAULT_MACHINE_VIEW: TableView<ColumnId, GroupId> = {
  sort: { column: 'processor', reversed: false },
  group: 'none',
  hidden: ['system', 'version'],
};

// Kept on this device and not in `preferences`: released servers refuse a value they don't know.
export const useMachineView = savedViews(
  'conduit.machines.view',
  (raw) => parseTableView(raw, COLUMNS, GROUPINGS) ?? DEFAULT_MACHINE_VIEW,
);
