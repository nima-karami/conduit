import { agentIconKindFromText } from '@conduit/workspace/agent-icon';
import { formatStateAge } from '@conduit/workspace/sidebar-state';
import { Monitor, Server, UserPlus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ProgramMark } from '../../agent-marks/live-mark';
import { PersonMark } from '../../components/person-mark';
import { useDialogs, useDirectory, useNavigation } from '../../shell/seams';
import type { Column } from '../table/columns';
import { DataTable, type TableGroup } from '../table/data-table';
import type { TableSort } from '../table/table-view';
import type { AgentActions } from './agent-actions';
import { NewAgentIn, SpaceMenu } from './agent-groups';
import { AgentIdentity, AgentRow } from './agent-row';
import type { Space } from './agent-tree';
import { AGENTS_STR } from './agents-strings';
import type { AgentTableGroup, ColumnId, GroupId, TableRow } from './table-model';
import { useLongPress } from './use-long-press';

const INDENT_PX = 30;
const MAX_INDENTS = 6;

const column = (id: ColumnId, width: number): Column<ColumnId> => ({
  id,
  label: AGENTS_STR.columns[id],
  width,
  // Active runs from the newest.
  ...(id === 'active' && { descendingFirst: true }),
});
/** The mark and 200 px of name. */
const NAME = column('name', 246);
const WIDTHS: Record<Exclude<ColumnId, 'name'>, number> = {
  space: 130,
  lead: 190,
  machine: 160,
  person: 100,
  program: 130,
  active: 90,
};
/** The first to go when the table is too narrow for all of them. */
const GOES: readonly ColumnId[] = ['program', 'person', 'active', 'lead', 'space', 'machine'];

/** The time, told again often enough for ages to the minute. */
function useNow(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function SpaceTools({ space, actions }: { space: Space; actions: AgentActions }) {
  const { share } = useDialogs();
  const me = useDirectory()?.me;
  const known = useDirectory()?.people ?? [];
  const people = [...new Set([space.owner, ...space.people])];
  return (
    <>
      {/* Ahead of the people, so that nothing moves when they show. */}
      <span className="agents-page__tools">
        {space.owner === me && (
          <button
            type="button"
            className="iconbtn"
            title={AGENTS_STR.shareSpace(space.name)}
            aria-label={AGENTS_STR.shareSpace(space.name)}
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
  );
}

function Cell({ column, row, now }: { column: ColumnId; row: TableRow; now: number }) {
  const { go } = useNavigation();
  const known = useDirectory()?.people ?? [];
  if (column === 'space') {
    const { space } = row;
    return (
      space && (
        <button
          type="button"
          // The list has one tab stop.
          tabIndex={-1}
          className="agent-table__space"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            go({ view: 'dashboard', section: 'agents', space: space.id });
          }}
        >
          {space.name}
        </button>
      )
    );
  }
  if (column === 'lead') {
    const { lead } = row;
    return (
      lead && (
        <>
          <ProgramMark
            icon={{ type: 'kind', kind: agentIconKindFromText(lead.harness) ?? 'terminal' }}
            size={16}
          />
          <span title={lead.title}>{lead.title}</span>
        </>
      )
    );
  }
  if (column === 'machine') {
    const Machine = row.machine.form === 'lite' ? Server : Monitor;
    return (
      row.machine.name && (
        <>
          <Machine size={14} aria-hidden />
          <span title={row.machine.name}>{row.machine.name}</span>
        </>
      )
    );
  }
  if (column === 'person') {
    const person = known.find((entry) => entry.id === row.owner);
    return (
      person && (
        <>
          <PersonMark person={person} decorative />
          <span title={person.name}>{row.person}</span>
        </>
      )
    );
  }
  if (column === 'program') return <span title={row.program}>{row.program}</span>;
  return <span>{formatStateAge(row.session.lastActivity, now)}</span>;
}

/** Every agent as one table. */
export function AgentTable({
  label,
  groups,
  group,
  sort,
  columns,
  onSort,
  folded,
  onFold,
  actions,
}: {
  label: string;
  groups: readonly AgentTableGroup[];
  group: GroupId;
  sort: TableSort<ColumnId>;
  /** Without the agent itself, which always shows. */
  columns: readonly ColumnId[];
  onSort: (sort: TableSort<ColumnId>) => void;
  folded: ReadonlySet<string>;
  onFold: (id: string) => void;
  actions: AgentActions;
}) {
  const { go } = useNavigation();
  const now = useNow();
  const press = useLongPress();
  const { dragged } = actions;
  const headed: TableGroup<TableRow>[] = groups.map(({ space, ...of }) => ({
    ...of,
    ...(space && {
      title: {
        foldLabel: AGENTS_STR.space(space.name),
        node: (
          <button
            type="button"
            className="agents-page__space-name"
            onClick={() => go({ view: 'dashboard', section: 'agents', space: space.id })}
          >
            <span>{space.name}</span>
          </button>
        ),
      },
      tools: <SpaceTools space={space} actions={actions} />,
    }),
  }));
  const spaceOf = (id: string) => groups.find((entry) => entry.id === id)?.space;

  return (
    <DataTable
      label={label}
      first={NAME}
      columns={columns.flatMap((id) => (id === 'name' ? [] : column(id, WIDTHS[id])))}
      goes={GOES}
      sort={sort}
      onSort={onSort}
      groups={headed}
      tree={group === 'lead'}
      folded={folded}
      onFold={onFold}
      onOpen={actions.open}
      onMenu={(row, at) => actions.menu(row, at, true)}
      drop={{
        takes: (id) => {
          const space = spaceOf(id);
          return !!space && !!dragged && dragged.session.space !== space.id;
        },
        drop: (id) => {
          const space = spaceOf(id);
          if (!space || !dragged) return;
          actions.drag(null);
          actions.move(dragged, space);
        },
      }}
      renderCell={(row, id) => <Cell column={id} row={row} now={now} />}
      renderRow={(row, attributes, { cells, setCursor, focus }) => (
        <AgentRow
          {...attributes}
          key={row.key}
          row={row}
          actions={actions}
          press={press}
          onCursor={setCursor}
          menuButton
        >
          <div
            role="rowheader"
            className="agent-table__name"
            style={{ paddingInlineStart: 10 + Math.min(row.indent, MAX_INDENTS) * INDENT_PX }}
          >
            <AgentIdentity row={row} actions={actions} onRenamed={focus} />
          </div>
          {cells}
        </AgentRow>
      )}
    />
  );
}
