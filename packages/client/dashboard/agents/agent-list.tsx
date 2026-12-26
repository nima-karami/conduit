import { agentIconKindFromText } from '@conduit/workspace/agent-icon';
import { MessageSquare, Monitor, Server, WifiOff } from 'lucide-react';
import {
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
  type RefObject,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { LiveMark } from '../../agent-marks/live-mark';
import { directoryMarkState } from '../../agent-marks/mark-state';
import { PersonMark } from '../../components/person-mark';
import { IconMore } from '../../icons';
import { liftGhost } from '../../motion/drag-ghost';
import { useStillWhilePressed } from '../../sessions/use-still-while-pressed';
import { useDirectory, useNetworkStore } from '../../shell/seams';
import { useWindowSize } from '../../shell/window-size';
import type { AgentRow } from './agent-tree';
import { AGENTS_STR } from './agents-strings';
import { agentId, TravellingRow } from './travelling-row';
import { useLongPress } from './use-long-press';

/** Fixed, so rows can be placed without measuring. */
const ROW_PX = 51;
/** A column of a machine's page is a list in a narrower panel. */
const ONE_MACHINE_ROW_PX = 45;
const PHONE_ROW_PX = 56;
const SPARE_ROWS = 10;
/** Deeper helpers keep this indent, so their names stay readable. */
const MAX_INDENTS = 6;

/** Which rows are near the part of the page that shows. The frame owns the scroller, and several lists share it. */
function useNear(list: RefObject<HTMLElement | null>, count: number, rowPx: number) {
  const [near, setNear] = useState({ first: 0, end: Math.min(count, 40) });
  useLayoutEffect(() => {
    const root = list.current;
    const scroller = root?.closest<HTMLElement>('.dash__content');
    if (!root || !scroller) return;
    const measure = () => {
      if (scroller.clientHeight === 0) return;
      const above = scroller.getBoundingClientRect().top - root.getBoundingClientRect().top;
      const first = Math.max(0, Math.min(count, Math.floor(above / rowPx) - SPARE_ROWS));
      const last = Math.ceil((above + scroller.clientHeight) / rowPx) + SPARE_ROWS;
      const end = Math.max(first, Math.min(count, last));
      setNear((now) => (now.first === first && now.end === end ? now : { first, end }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
    // A list above this one that grows or shrinks moves it without a scroll.
    if (scroller.firstElementChild) observer.observe(scroller.firstElementChild);
    scroller.addEventListener('scroll', measure, { passive: true });
    return () => {
      observer.disconnect();
      scroller.removeEventListener('scroll', measure);
    };
  }, [list, count, rowPx]);
  return { first: Math.min(near.first, count), end: Math.min(near.end, count) };
}

function RenameField({ name, onDone }: { name: string; onDone: (name: string | null) => void }) {
  const done = useRef(false);
  const finish = (value: string | null) => {
    if (done.current) return;
    done.current = true;
    const next = value?.trim();
    onDone(next && next !== name ? next : null);
  };
  return (
    <input
      autoFocus
      className="agent-row__rename"
      aria-label={AGENTS_STR.renameAgent(name)}
      defaultValue={name}
      maxLength={80}
      onFocus={(e) => e.currentTarget.select()}
      onClick={(e) => e.stopPropagation()}
      onBlur={(e) => finish(e.currentTarget.value)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') finish(e.currentTarget.value);
        if (e.key === 'Escape') finish(null);
      }}
    />
  );
}

export interface AgentListActions {
  open(row: AgentRow): void;
  menu(row: AgentRow, at: { x: number; y: number }, keyboard: boolean): void;
  canMove(row: AgentRow): boolean;
  drag(row: AgentRow | null): void;
  /** Whether the dragged agent can become this one's subagent. */
  canDrop(row: AgentRow): boolean;
  drop(row: AgentRow): void;
  /** The row being renamed, by key. */
  renaming: string | null;
  renamed(row: AgentRow, name: string | null): void;
}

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
  const rowPx = phone ? PHONE_ROW_PX : oneMachine ? ONE_MACHINE_ROW_PX : ROW_PX;
  const { first, end } = useNear(list, rows.length, rowPx);
  const { thisMachine } = useNetworkStore();
  const people = useDirectory()?.people ?? [];
  const me = useDirectory()?.me;
  const [cursor, setCursor] = useState<string | null>(null);
  const [target, setTarget] = useState<string | null>(null);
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

  const onKeyDown = (e: KeyboardEvent) => {
    const row = rows[at];
    const step: Record<string, () => void> = {
      ArrowDown: () => moveTo(Math.min(at + 1, rows.length - 1)),
      ArrowUp: () => moveTo(at < 0 ? rows.length - 1 : Math.max(at - 1, 0)),
      Home: () => moveTo(0),
      End: () => moveTo(rows.length - 1),
      ArrowLeft: () => row?.parent && moveTo(rows.findIndex((other) => other.key === row.parent)),
      ArrowRight: () => row && rows[at + 1]?.parent === row.key && moveTo(at + 1),
      Enter: () => row && actions.open(row),
      ContextMenu: () => row && menuAt(row, at),
      ...(e.shiftKey ? { F10: () => row && menuAt(row, at) } : {}),
    };
    if (e.ctrlKey || e.metaKey || e.altKey || !Object.hasOwn(step, e.key)) return;
    e.preventDefault();
    step[e.key]();
  };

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
        const { session, machine } = row;
        const person = row.owner !== me && people.find((entry) => entry.id === row.owner);
        const Machine = machine.form === 'lite' ? Server : Monitor;
        const offline = machine.online === false;
        const movable = actions.canMove(row);
        return (
          <TravellingRow
            key={row.key}
            agent={agentId(session, thisMachine)}
            id={`${id}-${index}`}
            role="treeitem"
            tabIndex={-1}
            className="agent-row"
            data-cursor={index === at || undefined}
            data-offline={offline || undefined}
            data-drop={target === row.key || undefined}
            aria-level={row.depth + 1}
            aria-posinset={places[index].position}
            aria-setsize={places[index].size}
            style={{
              top: index * rowPx,
              height: rowPx,
              paddingInlineStart: phone
                ? Math.min(row.depth, MAX_INDENTS) * 18
                : (oneMachine ? 10 : 12) + Math.min(row.depth, MAX_INDENTS) * 30,
            }}
            draggable={movable && actions.renaming !== row.key}
            onDragStart={(e: DragEvent) => {
              e.dataTransfer.effectAllowed = 'move';
              e.dataTransfer.setData('text/plain', session.title);
              if (e.currentTarget instanceof HTMLElement) liftGhost(e, e.currentTarget);
              actions.drag(row);
            }}
            onDragEnd={() => {
              setTarget(null);
              actions.drag(null);
            }}
            onDragOver={(e: DragEvent) => {
              if (!actions.canDrop(row)) return;
              e.preventDefault();
              e.dataTransfer.dropEffect = 'move';
              setTarget(row.key);
            }}
            onDragLeave={(e: DragEvent) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setTarget(null);
            }}
            onDrop={(e: DragEvent) => {
              setTarget(null);
              if (!actions.canDrop(row)) return;
              e.preventDefault();
              actions.drop(row);
            }}
            onMouseDown={(e: MouseEvent) => {
              // The tree holds the focus; the row under the pointer only becomes its cursor.
              if (e.target instanceof HTMLInputElement) return;
              setCursor(row.key);
            }}
            onPointerDown={(e) => press.start(e, (at) => actions.menu(row, at, false))}
            onPointerMove={press.move}
            onPointerUp={press.stop}
            onPointerCancel={press.stop}
            onTouchEnd={press.lift}
            onClick={() => {
              if (!press.took()) actions.open(row);
            }}
            onContextMenu={(e: MouseEvent) => {
              e.preventDefault();
              press.stop();
              setCursor(row.key);
              actions.menu(row, { x: e.clientX, y: e.clientY }, false);
            }}
          >
            <LiveMark
              icon={{ type: 'kind', kind: agentIconKindFromText(session.harness) ?? 'terminal' }}
              state={directoryMarkState(session.state, offline)}
              size={phone ? 20 : 24}
              label={offline ? AGENTS_STR.offline(machine.name) : AGENTS_STR.states[session.state]}
            />
            {actions.renaming === row.key ? (
              <RenameField
                name={session.title}
                onDone={(name) => {
                  actions.renamed(row, name);
                  list.current?.focus({ preventScroll: true });
                }}
              />
            ) : (
              <span className="agent-row__name">
                <span className="agent-row__title" title={session.title}>
                  {session.title}
                </span>
                {phone && !oneMachine && <span className="agent-row__where">{machine.name}</span>}
              </span>
            )}
            {!phone && row.connected > 0 && (
              <span
                className="agent-row__connected"
                role="img"
                title={AGENTS_STR.connected(row.connected)}
                aria-label={AGENTS_STR.connected(row.connected)}
              >
                <MessageSquare size={13} aria-hidden />
                {row.connected}
              </span>
            )}
            {!phone && !oneMachine ? (
              <span className="agent-row__machine">
                {machine.name && (
                  <>
                    <Machine size={14} aria-hidden />
                    <span title={machine.name}>{machine.name}</span>
                  </>
                )}
                {person && (
                  <span className="agent-row__person">
                    <PersonMark person={person} />
                  </span>
                )}
              </span>
            ) : (
              <span className="agent-row__person">{person && <PersonMark person={person} />}</span>
            )}
            {offline && (
              <span
                className="agent-row__offline"
                title={AGENTS_STR.offline(machine.name)}
                aria-hidden
              >
                <WifiOff size={13} />
              </span>
            )}
            {!phone && (
              <button
                type="button"
                // The tree has one tab stop; from the keyboard this is the menu key.
                tabIndex={-1}
                className="iconbtn agent-row__more"
                title={AGENTS_STR.menu.more(session.title)}
                aria-label={AGENTS_STR.menu.more(session.title)}
                aria-haspopup="menu"
                onClick={(e) => {
                  e.stopPropagation();
                  const { left, bottom } = e.currentTarget.getBoundingClientRect();
                  actions.menu(row, { x: left, y: bottom }, false);
                }}
              >
                <IconMore size={16} />
              </button>
            )}
          </TravellingRow>
        );
      })}
    </div>
  );
}
