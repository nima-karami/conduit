import { formatStateAge } from '@conduit/workspace/sidebar-state';
import { useMemo, useRef } from 'react';
import { EmptyState } from '../../components/empty-state';
import { PersonMark } from '../../components/person-mark';
import { type Column, useWidth } from '../table/columns';
import { DataTable } from '../table/data-table';
import type { TableSort } from '../table/table-view';
import {
  type ActivityColumn,
  type ActivityGroup,
  type ActivityRow,
  activityGroups,
} from './activity-model';
import { ACTIVITY_STR as STR } from './people-strings';
import { NO_DROP, NothingMatches, TableRowFrame, useNow } from './table-parts';

const column = (id: ActivityColumn, width: number): Column<ActivityColumn> => ({
  id,
  label: STR.columns[id],
  width,
  ...(id === 'when' && { descendingFirst: true }),
});
const NAME = column('person', 217);
const WIDTHS = { kind: 120, when: 110 };
const WHAT_PX = 240;
/** What a row ends in, which the table keeps free, and the page's padding on both sides. */
const END_PX = 44 + 40;
const GOES: readonly ActivityColumn[] = ['kind', 'when'];

export function ActivityTable({
  rows,
  filtering,
  onClear,
  group,
  sort,
  columns,
  onSort,
  folded,
  onFold,
}: {
  rows: readonly ActivityRow[];
  filtering: boolean;
  onClear(): void;
  group: ActivityGroup;
  sort: TableSort<ActivityColumn>;
  /** Without the person and what they did, which always show. */
  columns: readonly ActivityColumn[];
  onSort(sort: TableSort<ActivityColumn>): void;
  folded: ReadonlySet<string>;
  onFold(id: string): void;
}) {
  const now = useNow();
  const box = useRef<HTMLDivElement>(null);
  const width = useWidth(box);
  const groups = useMemo(
    () => activityGroups(rows, { sort, group }, now),
    [rows, sort, group, now],
  );
  const others = columns.flatMap((id) =>
    id === 'kind' || id === 'when' ? column(id, WIDTHS[id]) : [],
  );
  // What happened is the long part, so it takes whatever the other columns leave.
  const taken = others.reduce((sum, one) => sum + one.width, NAME.width + END_PX);
  const what = column('what', Math.max(WHAT_PX, width - taken));

  function cell(row: ActivityRow, id: ActivityColumn) {
    if (id === 'what') return <span title={row.did}>{row.did}</span>;
    if (id === 'kind') return <span>{row.kind}</span>;
    const at = new Date(row.at);
    return (
      <time dateTime={at.toISOString()} title={at.toLocaleString()}>
        {formatStateAge(row.at, now)}
      </time>
    );
  }

  return (
    <div ref={box} className="ptable">
      {rows.length === 0 ? (
        filtering ? (
          <NothingMatches onClear={onClear} />
        ) : (
          <EmptyState variant="pane" title={STR.none} />
        )
      ) : (
        <DataTable
          label={STR.table}
          first={NAME}
          columns={[what, ...others]}
          goes={GOES}
          sort={sort}
          onSort={onSort}
          groups={groups}
          tree={false}
          folded={folded}
          onFold={onFold}
          drop={NO_DROP}
          onOpen={() => {}}
          onMenu={() => {}}
          renderCell={cell}
          renderRow={(row, attributes, { cells, setCursor }) => (
            <TableRowFrame key={row.key} attributes={attributes} setCursor={setCursor}>
              <div role="rowheader" className="ptable__name">
                <PersonMark person={{ id: row.person, name: row.who }} decorative />
                <bdi className="ptable__title" title={row.who}>
                  {row.who}
                </bdi>
              </div>
              {cells}
            </TableRowFrame>
          )}
        />
      )}
    </div>
  );
}
