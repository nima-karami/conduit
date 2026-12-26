import type { FolderEntry } from '@conduit/protocol/network/folders';
import { GitBranch, Lock, Terminal } from 'lucide-react';
import {
  type MouseEvent,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { IconChevron, IconFolder } from '../icons';
import { FOLDER_STR } from './folder-browser-strings';
import type { FolderDetails } from './use-folder-listing';

/** Until the first row is measured. */
const ROW_PX = 42;
const VIEW_PX = 600;
const SPARE_ROWS = 12;
const DETAILS_DELAY_MS = 80;

export interface FolderRowsProps {
  listRef: RefObject<HTMLDivElement | null>;
  id: string;
  entries: readonly FolderEntry[];
  /** The row the keyboard is on. */
  cursor: string | null;
  selected: string | null;
  details: ReadonlyMap<string, FolderDetails>;
  /** Search results come from many folders, so each says where it is. */
  located: boolean;
  /** A new value is a new list, shown from its top. */
  listKey: string;
  busy: boolean;
  onSelect: (entry: FolderEntry) => void;
  onOpen: (entry: FolderEntry) => void;
  onVisible: (paths: readonly string[]) => void;
}

export function FolderRows({
  listRef,
  id,
  entries,
  cursor,
  selected,
  details,
  located,
  listKey,
  busy,
  onSelect,
  onOpen,
  onVisible,
}: FolderRowsProps) {
  const [top, setTop] = useState(0);
  const [view, setView] = useState(VIEW_PX);
  const [rowHeight, setRowHeight] = useState(ROW_PX);
  const firstRow = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const measure = () => {
      if (list.clientHeight > 0) setView(list.clientHeight);
      const height = firstRow.current?.getBoundingClientRect().height ?? 0;
      if (height > 0) setRowHeight(height);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    return () => observer.disconnect();
  }, [listRef]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: the first row of each list is measured before it is painted.
  useLayoutEffect(() => {
    const height = firstRow.current?.getBoundingClientRect().height ?? 0;
    if (height > 0) setRowHeight(height);
  }, [entries]);

  const at = cursor === null ? -1 : entries.findIndex((entry) => entry.path === cursor);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new list starts at its top or at the cursor.
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    if (at < 0) list.scrollTop = 0;
    setTop(list.scrollTop);
  }, [listKey]);
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list || at < 0) return;
    const start = at * rowHeight;
    if (start < list.scrollTop) list.scrollTop = start;
    else if (start + rowHeight > list.scrollTop + view) list.scrollTop = start + rowHeight - view;
    setTop(list.scrollTop);
  }, [at, listRef, rowHeight, view]);

  const first = Math.max(0, Math.min(Math.floor(top / rowHeight), entries.length - 1) - SPARE_ROWS);
  const end = Math.min(entries.length, Math.ceil((top + view) / rowHeight) + SPARE_ROWS);

  useEffect(() => {
    const timer = setTimeout(() => {
      onVisible(
        entries.slice(first, end).flatMap((entry) => (entry.access === 'ok' ? [entry.path] : [])),
      );
    }, DETAILS_DELAY_MS);
    return () => clearTimeout(timer);
  }, [entries, first, end, onVisible]);

  const onRow = (event: MouseEvent, entry: FolderEntry) => {
    const { pointerType } = event.nativeEvent as PointerEvent;
    if (pointerType === 'touch') onOpen(entry);
    else onSelect(entry);
  };

  return (
    <div
      ref={listRef}
      className="fb-list"
      role="listbox"
      tabIndex={0}
      aria-label={FOLDER_STR.folders}
      aria-busy={busy}
      aria-activedescendant={at >= first && at < end ? `${id}-${at}` : undefined}
      onScroll={(event) => setTop(event.currentTarget.scrollTop)}
    >
      <div className="fb-list__all" style={{ height: entries.length * rowHeight }}>
        <div className="fb-list__near" style={{ top: first * rowHeight }}>
          {entries.slice(first, end).map((entry, i) => {
            const index = first + i;
            const open = entry.access === 'ok';
            const more = details.get(entry.path);
            const reason =
              entry.access === 'ok' ? undefined : FOLDER_STR.failure[entry.access]('', entry.name);
            return (
              <div
                key={entry.path}
                ref={i === 0 ? firstRow : undefined}
                id={`${id}-${index}`}
                role="option"
                className={`fb-row${index === at ? ' fb-row--cursor' : ''}`}
                data-name={entry.name}
                aria-selected={entry.path === selected}
                aria-disabled={open ? undefined : true}
                aria-description={reason}
                aria-setsize={entries.length}
                aria-posinset={index + 1}
                title={reason}
                onClick={(event) => onRow(event, entry)}
                onDoubleClick={() => onOpen(entry)}
              >
                <span className="fb-row__icon" aria-hidden>
                  {open ? <IconFolder size={15} /> : <Lock size={14} />}
                </span>
                <span className="fb-row__name">
                  <span className="fb-row__label">{entry.name}</span>
                  {located && (
                    <span className="fb-row__where path-ltrunc">{`\u200e${entry.path}\u200e`}</span>
                  )}
                </span>
                <span className="fb-row__agents">
                  {more && more.agents > 0 && (
                    <span role="img" aria-label={FOLDER_STR.agents(more.agents)}>
                      <Terminal size={13} aria-hidden />
                      {more.agents}
                    </span>
                  )}
                </span>
                <span className="fb-row__branch">
                  {more?.branch && (
                    <span role="img" aria-label={FOLDER_STR.branch(more.branch)}>
                      <GitBranch size={13} aria-hidden />
                      <span className="fb-row__branch-name">{more.branch}</span>
                    </span>
                  )}
                </span>
                <span className="fb-row__go" aria-hidden>
                  {open && <IconChevron size={14} />}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
