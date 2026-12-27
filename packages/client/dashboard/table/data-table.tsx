import { ArrowDown, ArrowUp, ChevronDown } from 'lucide-react';
import {
  type CSSProperties,
  type DragEvent,
  type HTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { motionAllowed } from '../../motion/allowed';
import type { OrderChange } from '../../motion/moving-rows';
import { useStillWhilePressed } from '../../sessions/use-still-while-pressed';
import { type Column, placeColumns, useWidth } from './columns';
import { layOut, MOVE_MS, type PlacedRow, ROW_PX, type RowGroup, useMoves } from './place-rows';
import { rowKeys } from './row-keys';
import { TABLE_STR } from './table-strings';
import type { TableSort } from './table-view';
import { useNear } from './use-near';
import { useTableMotion } from './use-table-motion';
import './data-table.css';

/** The row of column names, which stays in sight over the rows. */
const HEADS_PX = 33;

export interface TableGroup<R> extends RowGroup<R> {
  /** A heading whose name is more than text, with a fold button of its own beside it. */
  readonly title?: { readonly node: ReactNode; readonly foldLabel: string };
  /** What stands at the heading's end. */
  readonly tools?: ReactNode;
}

/** What a row must carry to take its place in the table. */
export type RowAttributes = HTMLAttributes<HTMLElement> & {
  'data-key': string;
  'data-group': string;
  'data-cursor': true | undefined;
};

/**
 * A grid sorted by its column names, grouped or not, that draws only the rows near the view. The
 * caller draws each row; this places it.
 */
export function DataTable<C extends string, R extends PlacedRow>({
  label,
  first,
  columns,
  goes,
  sort,
  onSort,
  groups: latest,
  tree,
  folded,
  onFold,
  renderRow,
  renderCell,
  onOpen,
  onMenu,
  drop,
}: {
  label: string;
  /** The row's own column: always there, and drawn by `renderRow`. */
  first: Column<C>;
  columns: readonly Column<C>[];
  /** The order columns leave in when the table is too narrow. */
  goes: readonly C[];
  sort: TableSort<C>;
  onSort: (sort: TableSort<C>) => void;
  groups: readonly TableGroup<R>[];
  /** Rows stand under one another within their group. */
  tree: boolean;
  /** The groups folded shut, by their id. */
  folded: ReadonlySet<string>;
  onFold: (id: string) => void;
  renderRow: (
    row: R,
    attributes: RowAttributes,
    table: { cells: ReactNode; setCursor: (key: string) => void; focus: () => void },
  ) => ReactNode;
  renderCell: (row: R, column: C) => ReactNode;
  onOpen: (row: R) => void;
  /** The keyboard asked for a row's menu. */
  onMenu: (row: R, at: { x: number; y: number }) => void;
  /** Groups that take what is dragged over them. */
  drop: { takes(group: string): boolean; drop(group: string): void };
}) {
  const { shown: groups, pressed, onPointerDown } = useStillWhilePressed(latest);
  const id = useId();
  const table = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const { shown, places, end } = placeColumns(first, columns, goes, useWidth(table));
  const { entries, spans, height } = useMemo(
    () => layOut<R, TableGroup<R>>(groups, folded),
    [groups, folded],
  );
  const tops = useMemo(() => [...entries.map((entry) => entry.top), height], [entries, height]);
  const near = useNear(body, tops);
  const [cursor, setCursor] = useState<string | null>(null);
  const rows = useMemo(() => entries.filter((entry) => entry.kind === 'row'), [entries]);
  const at = rows.findIndex((entry) => entry.key === cursor);

  // What was on screen stays drawn until it has reached its new place, however far that is.
  const drawnKeys = useRef<ReadonlySet<string>>(new Set());
  const [leaving, setLeaving] = useState({ entries, keys: drawnKeys.current });
  if (leaving.entries !== entries) setLeaving({ entries, keys: drawnKeys.current });
  useEffect(() => {
    if (leaving.keys.size === 0) return;
    const timer = setTimeout(() => setLeaving((held) => ({ ...held, keys: new Set() })), MOVE_MS);
    return () => clearTimeout(timer);
  }, [leaving]);
  useLayoutEffect(() => {
    drawnKeys.current = new Set(entries.slice(near.first, near.end).map((entry) => entry.key));
  });
  const motion = useTableMotion();
  const order = useMemo(() => entries.map((entry) => entry.key), [entries]);
  /** The motion that loads late places the rows of this change. */
  const elsewhere = useRef(false);
  const takes = (change: OrderChange) => {
    if (elsewhere.current) return false;
    elsewhere.current = change.person || change.onlyGone;
    return elsewhere.current;
  };
  const fold = (group: string) => {
    elsewhere.current = !!motion && motionAllowed();
    onFold(group);
  };
  useMoves(body, entries, elsewhere);

  const rowId = (key: string) => `${id}-${key}`;
  const moveTo = (index: number) => {
    const entry = rows[index];
    if (!entry) return;
    setCursor(entry.key);
    const scroller = body.current?.closest<HTMLElement>('.dash__content');
    if (!body.current || !scroller) return;
    const view = scroller.getBoundingClientRect();
    const top = body.current.getBoundingClientRect().top + entry.top;
    if (top < view.top + HEADS_PX) scroller.scrollTop -= view.top + HEADS_PX - top;
    else if (top + ROW_PX > view.bottom) scroller.scrollTop += top + ROW_PX - view.bottom;
  };
  const menuAt = () => {
    const box = body.current?.getBoundingClientRect();
    const entry = rows[at];
    onMenu(entry.row, { x: (box?.left ?? 0) + 40, y: (box?.top ?? 0) + entry.top + ROW_PX });
  };
  const onKeyDown = (e: KeyboardEvent) => {
    // The column names and group headings are buttons with keys of their own.
    if (e.target !== e.currentTarget) return;
    const listed = rows.map((entry) => entry.row);
    rowKeys(e, listed, at, { move: moveTo, open: onOpen, menu: menuAt });
  };

  const [over, setOver] = useState<string | null>(null);
  /** The group that would take what is dragged, were it let go here. */
  const taking = (target: EventTarget) => {
    const under = (target as Element).closest<HTMLElement>('[data-group]')?.dataset.group;
    return under !== undefined && drop.takes(under) ? under : null;
  };

  const head = (column: Column<C>) => {
    const sorted = sort.column === column.id;
    // Up: the smallest, or A, comes first.
    const ascending = (column.descendingFirst ?? false) === sort.reversed;
    const Arrow = ascending ? ArrowUp : ArrowDown;
    return (
      <div
        key={column.id}
        role="columnheader"
        className="dtable__head"
        aria-sort={sorted ? (ascending ? 'ascending' : 'descending') : 'none'}
        style={places.get(column.id)}
        data-first={column.id === first.id || undefined}
      >
        <button
          type="button"
          title={TABLE_STR.sortBy(column.label)}
          data-sorted={sorted || undefined}
          onClick={() => onSort({ column: column.id, reversed: sorted && !sort.reversed })}
        >
          {column.label}
          {sorted && <Arrow size={12} aria-hidden />}
        </button>
      </div>
    );
  };

  const focus = () => table.current?.focus({ preventScroll: true });
  return (
    <div
      ref={table}
      className="dtable"
      role={tree ? 'treegrid' : 'grid'}
      tabIndex={0}
      aria-label={label}
      aria-rowcount={entries.length + 1}
      aria-activedescendant={at < 0 ? undefined : rowId(rows[at].key)}
      onKeyDown={onKeyDown}
      onPointerDown={onPointerDown}
      onFocus={(e) => {
        if (e.target === e.currentTarget && at < 0) setCursor(rows[0]?.key ?? null);
      }}
    >
      <div role="row" aria-rowindex={1} className="dtable__heads">
        {[first, ...shown].map(head)}
      </div>
      <div
        ref={body}
        role="rowgroup"
        className="dtable__body"
        style={{ height }}
        onDragOver={(e: DragEvent) => {
          // A row that takes it itself comes before its group.
          const group = e.defaultPrevented ? null : taking(e.target);
          setOver(group);
          if (group === null) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
        }}
        onDragLeave={(e: DragEvent) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(null);
        }}
        onDrop={(e: DragEvent) => {
          const group = e.defaultPrevented ? null : taking(e.target);
          setOver(null);
          if (group === null) return;
          e.preventDefault();
          drop.drop(group);
        }}
      >
        {spans.map(
          ({ group, top, height }) =>
            over === group.id &&
            drop.takes(group.id) && (
              <div key={group.id} className="dtable__drop" style={{ top, height }} aria-hidden />
            ),
        )}
        {entries.map((entry, index) => {
          const inView = index >= near.first && index < near.end;
          // The cursor is always there, so a screen reader is told of it before the page scrolls.
          if (!inView && entry.key !== cursor && !leaving.keys.has(entry.key)) return null;
          const style: CSSProperties = { top: entry.top, height: entry.height };
          const { group } = entry;
          if (entry.kind === 'heading')
            return (
              <Heading
                key={entry.key}
                entryKey={entry.key}
                group={group}
                index={index + 2}
                style={style}
                open={!folded.has(group.id)}
                onFold={fold}
              />
            );
          const { row, position, size } = entry;
          return renderRow(
            row,
            {
              'data-key': entry.key,
              'data-group': group.id,
              'data-cursor': entry.key === cursor || undefined,
              id: rowId(row.key),
              role: 'row',
              'aria-rowindex': index + 2,
              ...(tree && {
                'aria-level': row.depth + 1,
                'aria-posinset': position,
                'aria-setsize': size,
              }),
              style: { ...style, paddingInlineEnd: end },
            },
            {
              setCursor,
              focus,
              cells: shown.map((column) => (
                <div
                  key={column.id}
                  role="gridcell"
                  className="dtable__cell"
                  data-column={column.id}
                  style={places.get(column.id)}
                >
                  {renderCell(row, column.id)}
                </div>
              )),
            },
          );
        })}
      </div>
      {motion && (
        <motion.TableMotion
          body={body}
          order={order}
          folded={[...folded].join()}
          held={pressed}
          takes={takes}
        />
      )}
    </div>
  );
}

function Heading<R>({
  entryKey,
  group,
  index,
  style,
  open,
  onFold,
}: {
  entryKey: string;
  group: TableGroup<R>;
  index: number;
  style: CSSProperties;
  open: boolean;
  onFold: (id: string) => void;
}) {
  const name = group.label ?? '';
  const chevron = <ChevronDown size={14} aria-hidden />;
  return (
    <div
      data-key={entryKey}
      data-group={group.id}
      role="row"
      aria-rowindex={index}
      aria-label={name}
      className="dtable__group"
      style={style}
    >
      <div role="rowheader" className="dtable__group-cell">
        <h2>
          <button
            type="button"
            className="dtable__fold"
            aria-label={group.title?.foldLabel}
            aria-expanded={open}
            onClick={() => onFold(group.id)}
          >
            {chevron}
            {!group.title && <span title={name}>{name}</span>}
          </button>
          {group.title?.node}
        </h2>
        <span className="dtable__count">{group.rows.length.toLocaleString()}</span>
        {group.tools}
      </div>
    </div>
  );
}
