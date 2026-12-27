import { type KeyboardEvent, useId, useMemo, useRef, useState } from 'react';
import { PersonMark } from '../../components/person-mark';
import { useStillWhilePressed } from '../../sessions/use-still-while-pressed';
import { useDirectory } from '../../shell/seams';
import { useWindowSize } from '../../shell/window-size';
import { rowKeys } from '../table/row-keys';
import { useNear } from '../table/use-near';
import { useTableMotion } from '../table/use-table-motion';
import { AgentIdentity, type AgentListActions, AgentRow as Row } from './agent-row';
import type { AgentRow } from './agent-tree';
import { useLongPress } from './use-long-press';

export type { AgentListActions } from './agent-row';

/** Fixed, so rows can be placed without measuring. A machine's page is a list in a narrow panel. */
const ROW_PX = 45;
const PHONE_ROW_PX = 56;
/** Deeper helpers keep this indent, so their names stay readable. */
const MAX_INDENTS = 6;

/** The two-line rows of a phone, and the compact list of a machine's page. */
export function AgentList({
  label,
  rows: latest,
  actions,
  oneMachine = false,
}: {
  label: string;
  rows: readonly AgentRow[];
  actions: AgentListActions;
  /** The page is about one machine, so its name would only repeat. */
  oneMachine?: boolean;
}) {
  const { shown: rows, onPointerDown } = useStillWhilePressed(latest);
  const id = useId();
  const list = useRef<HTMLDivElement>(null);
  const phone = useWindowSize() === 'phone';
  const rowPx = phone ? PHONE_ROW_PX : ROW_PX;
  const tops = useMemo(
    () => Array.from({ length: rows.length + 1 }, (_, i) => i * rowPx),
    [rows.length, rowPx],
  );
  const { first, end } = useNear(list, tops);
  const motion = useTableMotion();
  const order = useMemo(() => rows.map((row) => row.key), [rows]);
  const people = useDirectory()?.people ?? [];
  const me = useDirectory()?.me;
  const [cursor, setCursor] = useState<string | null>(null);
  const press = useLongPress();
  const at = rows.findIndex((row) => row.key === cursor);

  const places = useMemo(() => {
    const sizes = new Map<string | null, number>();
    const positions = rows.map((row) => {
      const next = (sizes.get(row.parent) ?? 0) + 1;
      sizes.set(row.parent, next);
      return next;
    });
    return rows.map((row, i) => ({ position: positions[i], size: sizes.get(row.parent) ?? 1 }));
  }, [rows]);

  const drawn = Array.from({ length: end - first }, (_, i) => first + i);
  // Always there, so that a screen reader is told of it before the page has scrolled to it.
  if (at >= 0 && at < first) drawn.unshift(at);
  else if (at >= end) drawn.push(at);

  const moveTo = (index: number) => {
    const row = rows[index];
    if (!row) return;
    setCursor(row.key);
    const scroller = list.current?.closest<HTMLElement>('.dash__content');
    if (!list.current || !scroller) return;
    const view = scroller.getBoundingClientRect();
    const top = list.current.getBoundingClientRect().top + index * rowPx;
    if (top < view.top) scroller.scrollTop -= view.top - top;
    else if (top + rowPx > view.bottom) scroller.scrollTop += top + rowPx - view.bottom;
  };
  const menuAt = (row: AgentRow, index: number) => {
    const box = list.current?.getBoundingClientRect();
    actions.menu(row, { x: (box?.left ?? 0) + 40, y: (box?.top ?? 0) + (index + 1) * rowPx }, true);
  };

  const onKeyDown = (e: KeyboardEvent) =>
    rowKeys(e, rows, at, { move: moveTo, open: actions.open, menu: (row) => menuAt(row, at) });

  return (
    <div
      ref={list}
      className="agent-list"
      role="tree"
      tabIndex={0}
      aria-label={label}
      aria-activedescendant={at < 0 ? undefined : `${id}-${at}`}
      style={{ height: rows.length * rowPx }}
      onKeyDown={onKeyDown}
      onPointerDown={onPointerDown}
      onFocus={(e) => {
        if (e.target === e.currentTarget && at < 0) setCursor(rows[0]?.key ?? null);
      }}
    >
      {drawn.map((index) => {
        const row = rows[index];
        const person = row.owner !== me && people.find((entry) => entry.id === row.owner);
        return (
          <Row
            key={row.key}
            data-key={row.key}
            row={row}
            actions={actions}
            press={press}
            onCursor={setCursor}
            menuButton={!phone}
            id={`${id}-${index}`}
            role="treeitem"
            data-cursor={index === at || undefined}
            aria-level={row.depth + 1}
            aria-posinset={places[index].position}
            aria-setsize={places[index].size}
            style={{
              top: index * rowPx,
              height: rowPx,
              paddingInlineStart: phone
                ? Math.min(row.depth, MAX_INDENTS) * 18
                : 10 + Math.min(row.depth, MAX_INDENTS) * 30,
            }}
          >
            <AgentIdentity
              row={row}
              actions={actions}
              onRenamed={() => list.current?.focus({ preventScroll: true })}
              markSize={phone ? 20 : 24}
              connected={!phone}
              person={
                <span className="agent-row__person">
                  {person && <PersonMark person={person} />}
                </span>
              }
            >
              {phone && !oneMachine && <span className="agent-row__where">{row.machine.name}</span>}
            </AgentIdentity>
          </Row>
        );
      })}
      {motion && <motion.ListMotion list={list} order={order} />}
    </div>
  );
}
