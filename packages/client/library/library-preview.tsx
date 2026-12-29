import {
  LIBRARY_LIMITS,
  type LibraryCollection,
  type LibrarySource,
  type PreviewEntry,
  type SourceStatus,
} from '@conduit/workspace/contracts/library';
import {
  createContext,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import { getLibraryBridge } from '../bridge';
import { useRemovable } from '../components/row-removal';
import { IconChevron } from '../icons';
import { IconWorking } from '../loading/loading';
import { useMovingRows } from '../motion/moving-rows';
import { type Group, useUnfolding } from '../motion/unfolding';
import { agentPath, collectionFileCount, matchingExclude, rowExclude } from './library-browser';
import { libraryError } from './library-state';
import { LIBRARY_STR as S } from './library-strings';
import '../components/loading-places.css';

export type LibraryRowAction = (
  collection: LibraryCollection,
  source: LibrarySource,
  entry: PreviewEntry | undefined,
  event: MouseEvent<HTMLButtonElement>,
  rowId: string,
) => void;

type BrowseProps = {
  collection: LibraryCollection;
  statuses?: Record<string, SourceStatus>;
  revision: number;
  onAction: LibraryRowAction;
  busy: boolean;
  menuRow?: string;
  committedSources?: ReadonlyMap<string, LibrarySource>;
};

const FOLDERS: Group = { blocks: 'tr', lines: 'tr', chevron: '.library-tree-label svg' };
/** A row, and not the picture of one that has gone. */
const ROWS = '[data-tree-row]:not([aria-hidden])';
const treeRowOf = (element: HTMLElement) => element.dataset.treeRow ?? null;
/** A folder holds what is open itself; the tree hears of it, to move in the same commit. */
const Turned = createContext(() => {});

export function LibraryTree({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLTableElement>(null);
  const [turns, setTurns] = useState(0);
  const [turned] = useState(() => () => setTurns((count) => count + 1));
  useUnfolding(ref, String(turns), FOLDERS);
  // Only what a person removes: the folders' rows are the unfolding's.
  useRemovable(useMovingRows(ref, null, treeRowOf, false, `tr${ROWS}`, (change) => change.person));
  const focusedRow = useRef<HTMLTableRowElement | null>(null);
  useEffect(() => {
    const table = ref.current;
    if (!table) return;
    let previousRows: HTMLTableRowElement[] = [];
    const reconcileRows = () => {
      const rows = [...table.querySelectorAll<HTMLTableRowElement>(ROWS)];
      const focused = focusedRow.current;
      if (focused && !table.contains(focused)) {
        const index = previousRows.indexOf(focused);
        const nearest = rows[Math.min(Math.max(index, 0), rows.length - 1)];
        focusedRow.current = null;
        if (document.activeElement === document.body) nearest?.focus();
      }
      if (!rows.some((row) => row.tabIndex === 0) && rows[0]) rows[0].tabIndex = 0;
      previousRows = rows;
    };
    const clearOutsideFocus = (event: FocusEvent) => {
      if (event.target instanceof Node && !table.contains(event.target)) focusedRow.current = null;
    };
    const clearConnectedRowOnBlur = (event: FocusEvent) => {
      if (event.relatedTarget) return;
      const row = focusedRow.current;
      queueMicrotask(() => {
        if (
          row &&
          focusedRow.current === row &&
          table.contains(row) &&
          !table.contains(document.activeElement)
        )
          focusedRow.current = null;
      });
    };
    reconcileRows();
    const observer = new MutationObserver(reconcileRows);
    observer.observe(table, { childList: true, subtree: true });
    document.addEventListener('focusin', clearOutsideFocus);
    table.addEventListener('focusout', clearConnectedRowOnBlur);
    return () => {
      observer.disconnect();
      document.removeEventListener('focusin', clearOutsideFocus);
      table.removeEventListener('focusout', clearConnectedRowOnBlur);
    };
  }, []);

  function navigate(event: KeyboardEvent<HTMLTableElement>) {
    if (!(event.target instanceof HTMLElement)) return;
    const row = event.target.closest<HTMLTableRowElement>('[data-tree-row]');
    if (!row) return;
    const rows = [...event.currentTarget.querySelectorAll<HTMLTableRowElement>(ROWS)];
    const index = rows.indexOf(row);
    const depth = Number(row.getAttribute('aria-level'));
    const expanded = row.getAttribute('aria-expanded');
    const toggle = () => row.querySelector<HTMLButtonElement>('.library-tree-label')?.click();
    let target: HTMLElement | undefined;
    switch (event.key) {
      case 'ArrowUp':
        target = rows[index - 1];
        break;
      case 'ArrowDown':
        target = rows[index + 1];
        break;
      case 'Home':
        target = rows[0];
        break;
      case 'End':
        target = rows.at(-1);
        break;
      case 'ArrowRight':
        if (expanded === 'false') toggle();
        else if (expanded === 'true' && Number(rows[index + 1]?.getAttribute('aria-level')) > depth)
          target = rows[index + 1];
        break;
      case 'ArrowLeft':
        if (expanded === 'true') toggle();
        else
          target = rows
            .slice(0, index)
            .findLast((item) => Number(item.getAttribute('aria-level')) < depth);
        break;
      case 'Enter':
        if (event.target !== row) return;
        toggle();
        break;
      case 'ContextMenu':
      case 'F10':
        if (event.key === 'F10' && !event.shiftKey) return;
        row.querySelector<HTMLButtonElement>('.library-row-more')?.click();
        break;
      default:
        return;
    }
    event.preventDefault();
    target?.focus();
  }

  return (
    <table
      ref={ref}
      className="library-tree"
      role="treegrid"
      aria-label={S.treeLabel}
      onKeyDown={navigate}
      onFocus={(event) => {
        const row = event.target.closest<HTMLTableRowElement>('[data-tree-row]');
        if (!row) return;
        for (const item of event.currentTarget.querySelectorAll<HTMLTableRowElement>(
          '[data-tree-row][tabindex="0"]',
        ))
          item.tabIndex = -1;
        row.tabIndex = 0;
        focusedRow.current = row;
      }}
    >
      <Turned value={turned}>{children}</Turned>
    </table>
  );
}

export function LibraryPreview({
  view,
  ...props
}: BrowseProps & { view?: { role: string; readable: boolean } }) {
  const roots = props.collection.sources.slice(0, LIBRARY_LIMITS.browsePage);
  const overflow = props.collection.sources.length - roots.length;
  const sources = (
    <>
      {roots.map((source, index) => (
        <PreviewNode
          key={source.id}
          {...props}
          source={source}
          depth={view ? 1 : 0}
          initiallyOpen={index === 0}
        />
      ))}
      {overflow > 0 && <PreviewMessage>{S.more(overflow)}</PreviewMessage>}
    </>
  );
  return view ? (
    <CollectionGroup {...props} {...view}>
      {sources}
    </CollectionGroup>
  ) : (
    sources
  );
}

function CollectionGroup({
  collection,
  statuses,
  role,
  readable,
  children,
}: BrowseProps & { role: string; readable: boolean; children: ReactNode }) {
  const [expanded, expand] = useState(true);
  const turned = useContext(Turned);
  return (
    <>
      <tr
        className="library-root library-collection-group"
        data-tree-row={collection.id}
        data-excluded={!readable}
        tabIndex={-1}
        aria-level={1}
        aria-expanded={readable ? expanded : undefined}
      >
        <td>
          <TreeLabel
            depth={0}
            collapsed={!readable}
            expanded={readable ? expanded : undefined}
            toggle={
              readable
                ? () => {
                    expand(!expanded);
                    turned();
                  }
                : undefined
            }
          >
            {collection.name}{' '}
            <small>
              {readable
                ? `collection · ${S.sources(collection.sources.length)}`
                : `not readable by ${role}`}
            </small>
          </TreeLabel>
        </td>
        <td />
        <td>{readable ? collectionFileCount(collection, statuses).toLocaleString() : '—'}</td>
        <td />
      </tr>
      {readable && expanded && children}
    </>
  );
}

function TreeLabel({
  depth,
  children,
  expanded,
  toggle,
  collapsed,
}: {
  depth: number;
  children: ReactNode;
  expanded?: boolean;
  toggle?: () => void;
  collapsed?: boolean;
}) {
  const style = { paddingInlineStart: 8 + depth * 18 };
  return toggle ? (
    <button
      type="button"
      className="library-tree-label"
      style={style}
      aria-expanded={expanded}
      tabIndex={-1}
      onClick={toggle}
    >
      <IconChevron size={12} className={expanded ? 'library-tree-chevron--expanded' : undefined} />
      <span>{children}</span>
    </button>
  ) : (
    <span className="library-tree-label" style={style}>
      {collapsed && <IconChevron size={12} />}
      <span>{children}</span>
    </span>
  );
}

function PreviewMessage({ waiting, children }: { waiting?: boolean; children: ReactNode }) {
  return (
    <tr>
      <td colSpan={4}>
        <small
          className={waiting ? 'library-tree-message drop-line' : 'library-tree-message'}
          role="status"
        >
          {waiting && <IconWorking size={12} />}
          {children}
        </small>
      </td>
    </tr>
  );
}

function sharedReason(source: LibrarySource, entry?: PreviewEntry) {
  switch (entry?.excluded) {
    case 'never_served':
      return ['Never shared', 'secrets'];
    case 'gitignored':
      return ['Never shared', 'in .gitignore'];
    case 'binary':
      return ['Listed, never read', 'binary'];
    case 'excluded':
      return [
        'Excluded',
        matchingExclude(source, entry.rel || source.path.split(/[\\/]/).at(-1) || source.name),
      ];
    default:
      return undefined;
  }
}

function sourcePreviewVersion(source: LibrarySource) {
  return JSON.stringify([source.path, source.exclude]);
}

function PreviewNode({
  collection,
  source,
  statuses,
  revision,
  entry,
  depth,
  initiallyOpen,
  onAction,
  busy,
  menuRow,
  committedSources,
  pendingEntry,
}: BrowseProps & {
  source: LibrarySource;
  entry?: PreviewEntry;
  depth: number;
  initiallyOpen?: boolean;
  pendingEntry?: boolean;
}) {
  const [expanded, expand] = useState(initiallyOpen ?? false);
  const turned = useContext(Turned);
  const [loaded, setLoaded] = useState<{
    revision: number;
    sourceVersion: string;
    value: { entries: PreviewEntry[] } | { error: string };
  }>();
  const rel = entry?.rel ?? '';
  const status = statuses?.[source.id];
  const missing = status?.state === 'missing';
  const exactFolderExclude =
    !!rel &&
    !!entry &&
    ['folder', 'skill'].includes(entry.kind) &&
    source.exclude.some(
      (pattern) => pattern === rowExclude(rel, true) || pattern === rowExclude(rel, true).slice(1),
    );
  const visibleEntry =
    exactFolderExclude && !entry.excluded ? { ...entry, excluded: 'excluded' as const } : entry;
  const fileSource = !entry && source.kind === 'file';
  const expandable = entry
    ? ['folder', 'skill'].includes(entry.kind) && !visibleEntry?.excluded
    : !missing && !fileSource;
  const open = expanded && expandable;
  const load = open || (fileSource && !missing);
  const collectionId = collection.id;
  const sourceId = source.id;

  const committedSource = committedSources ? committedSources.get(sourceId) : source;
  const expectedVersion = sourcePreviewVersion(source);
  const committedVersion = committedSource && sourcePreviewVersion(committedSource);

  useEffect(() => {
    const library = getLibraryBridge();
    if (!load || !library || committedVersion === undefined) return;
    let active = true;
    void library.preview(collectionId, sourceId, rel).then(
      (result) => {
        if (active)
          setLoaded({
            revision,
            sourceVersion: committedVersion,
            value: result.ok ? { entries: result.value } : { error: result.error.message },
          });
      },
      (error: unknown) => {
        if (active)
          setLoaded({
            revision,
            sourceVersion: committedVersion,
            value: { error: libraryError(error) },
          });
      },
    );
    return () => {
      active = false;
    };
  }, [collectionId, sourceId, rel, load, revision, committedVersion]);

  const page =
    loaded && (loaded.revision === revision || 'entries' in loaded.value)
      ? loaded.value
      : undefined;
  const entries = page && 'entries' in page ? page.entries : [];
  const previewPending =
    committedVersion !== expectedVersion || loaded?.sourceVersion !== expectedVersion;
  const pending = pendingEntry || (fileSource && !missing && previewPending);
  const knownFileExclude =
    fileSource &&
    !missing &&
    matchingExclude(source, source.path.split(/[\\/]/).at(-1) || source.name);
  const fileEntry: PreviewEntry | undefined =
    fileSource && !missing
      ? (entries[0] ??
        (knownFileExclude ? { rel: '', kind: 'doc', excluded: 'excluded' } : undefined))
      : undefined;
  const shownEntry = visibleEntry ?? fileEntry;
  const name = rel.split('/').at(-1) || source.name;
  const reason =
    sharedReason(source, shownEntry) ??
    (pending ? [S.previewPending] : undefined) ??
    (fileSource && page && 'error' in page ? [page.error] : undefined);
  const path =
    reason || missing || (fileSource && !fileEntry)
      ? undefined
      : agentPath(collection, source, rel);
  const rowId = `${collection.id}/${source.id}/${rel}`;
  return (
    <>
      <tr
        className={entry ? undefined : 'library-root'}
        data-excluded={!!reason || missing}
        data-tree-row={rowId}
        tabIndex={-1}
        aria-level={depth + 1}
        aria-expanded={expandable ? expanded : undefined}
      >
        <td>
          <TreeLabel
            depth={depth}
            expanded={expandable ? expanded : undefined}
            toggle={
              expandable
                ? () => {
                    expand(!expanded);
                    turned();
                  }
                : undefined
            }
          >
            <bdi>{name}</bdi>
            {!entry && <small title={source.path}>{source.path}</small>}
          </TreeLabel>
        </td>
        <td>
          <code title={path}>{path ?? '—'}</code>
        </td>
        <td>{!entry && status && status.files.toLocaleString()}</td>
        <td>
          <div className="library-shared">
            {reason && (
              <span className={pending ? 'drop-line' : undefined}>
                {pending && <IconWorking size={12} />}
                <span className="library-tag">{reason[0]}</span>
                {reason[1] && <small> · {reason[1]}</small>}
              </span>
            )}
            <button
              type="button"
              className="iconbtn library-more library-row-more"
              aria-label={entry ? `Actions for ${name}` : `Source actions for ${name}`}
              aria-haspopup="menu"
              tabIndex={-1}
              aria-expanded={menuRow === rowId}
              disabled={busy || !!pending}
              onClick={(event) => onAction(collection, source, shownEntry, event, rowId)}
            >
              ⋯
            </button>
          </div>
        </td>
      </tr>
      {open && !entries.length && (
        <PreviewMessage waiting={!page}>
          {!page ? S.previewLoading : 'error' in page ? page.error : S.previewEmpty}
        </PreviewMessage>
      )}
      {open &&
        entries.slice(0, LIBRARY_LIMITS.browsePage).map((child) => (
          <PreviewNode
            key={child.rel}
            {...{
              collection,
              source,
              statuses,
              revision,
              onAction,
              busy,
              menuRow,
              committedSources,
            }}
            entry={child}
            pendingEntry={previewPending}
            depth={depth + 1}
          />
        ))}
      {open && entries.length > LIBRARY_LIMITS.browsePage && (
        <PreviewMessage>{S.more(entries.length - LIBRARY_LIMITS.browsePage)}</PreviewMessage>
      )}
    </>
  );
}
