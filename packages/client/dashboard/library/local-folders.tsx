import { BUILT_IN_PROFILES } from '@conduit/workspace/conduit-mcp/policy-profiles';
import type { ProfileId } from '@conduit/workspace/conduit-mcp/policy-types';
import {
  LIBRARY_LIMITS,
  type LibraryCollection,
  type LibrarySource,
} from '@conduit/workspace/contracts/library';
import { type DragEvent, type MouseEvent, useEffect, useRef, useState } from 'react';
import { pathForDroppedFile } from '../../bridge';
import { ConfirmDialog, type ConfirmState } from '../../components/confirm-dialog';
import { ContextMenu, type MenuState } from '../../components/context-menu';
import { hangOn, isSecondPress } from '../../components/menu-button';
import { removingRow } from '../../components/row-removal';
import { clipboardPathText } from '../../files/clipboard-paths';
import { requestHost } from '../../host-request';
import { IconWarning } from '../../icons';
import {
  agentPath,
  collectionFileCount,
  collectionReaders,
  locateSource,
  roleCanRead,
  rowExclude,
  toggleExclude,
} from '../../library/library-browser';
import { LibraryPreview, type LibraryRowAction, LibraryTree } from '../../library/library-preview';
import { libraryError, useLibraryState } from '../../library/library-state';
import { LIBRARY_STR as S } from '../../library/library-strings';
import { IconWorking, Waiting } from '../../loading/loading';
import { useConduitMcp } from '../../messages/use-conduit-mcp';
import { useMovingRows } from '../../motion/moving-rows';
import { type Group, useUnfolding } from '../../motion/unfolding';
import { pushToast } from '../../overlays/toast-store';
import '../../components/loading-places.css';

const ROW_MENU_MIN_WIDTH = 235;
const PICK_TIMEOUT_MS = 30 * 60_000;
const rowIdOf = (element: HTMLElement) => element.dataset.row ?? null;
/** Who reads a collection, chosen below its heading. */
const READERS: Group = { blocks: '.library-detail > *', lines: '.library-detail-title > label' };
const idPart = () => crypto.randomUUID().slice(0, 8);
const basename = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? S.fallbackFolder;

function sourceName(path: string, sources: readonly { name: string }[]): string {
  const base =
    basename(path).replace(/^\.+/, '').slice(0, LIBRARY_LIMITS.nameMax) || S.fallbackSource;
  const used = new Set(sources.map((source) => source.name.toLowerCase()));
  let candidate = base;
  for (let counter = 2; used.has(candidate.toLowerCase()); counter++) {
    const suffix = ` (${counter})`;
    candidate = base.slice(0, LIBRARY_LIMITS.nameMax - suffix.length) + suffix;
  }
  return candidate;
}

function focusTreeRow(tree: HTMLDivElement | null, rowId: string) {
  const rows = tree?.querySelectorAll<HTMLTableRowElement>('[data-tree-row]');
  if (!rows) return;
  const collectionId = rowId.split('/')[0];
  const options = Array.from(rows);
  (
    options.find((row) => row.dataset.treeRow === rowId) ??
    options.find((row) => row.dataset.treeRow === collectionId)
  )?.focus();
}

export function LocalFolders({
  initialId,
  registerBack,
  titled = true,
}: {
  /** False where the page around it is already headed with this title. */
  titled?: boolean;
  initialId?: string;
  registerBack: (back: (() => boolean) | null) => void;
}) {
  const [editing, editRoles] = useState('');
  const library = useLibraryState();
  const { config, state, save } = library;
  const policy = useConduitMcp().state?.policy;
  const [selected, select] = useState(initialId);
  const [nameEdit, setNameEdit] = useState<{ id: string; name: string; creating?: boolean }>();
  const [sourceEdit, setSourceEdit] = useState<{
    collectionId: string;
    id: string;
    excludes: string;
  }>();
  const [menu, setMenu] = useState<MenuState & { rowId?: string }>();
  const [dialog, setDialog] = useState<ConfirmState>();
  const [checking, setChecking] = useState(false);
  const [viewRole, setViewRole] = useState<ProfileId>();
  const [announcement, announce] = useState('');
  const [focusList, setFocusList] = useState(!!initialId);
  const treeScroll = useRef<HTMLDivElement>(null);
  const [focusSource, setFocusSource] = useState<string>();
  const listRef = useRef<HTMLUListElement>(null);
  const newRef = useRef<HTMLButtonElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const detailRef = useRef<HTMLElement>(null);
  useUnfolding(detailRef, editing, READERS);

  const collections = [...(config?.collections ?? [])].sort((a, b) => a.name.localeCompare(b.name));
  const draft =
    nameEdit?.creating && !collections.some(({ id }) => id === nameEdit.id)
      ? { id: '', name: nameEdit.name, sources: [] }
      : undefined;
  const collection =
    draft ?? collections.find(({ id }) => id === (nameEdit?.id ?? selected)) ?? collections[0];
  const busy = library.saving || checking;
  const roles = [...BUILT_IN_PROFILES, ...(policy?.profiles.filter((role) => !role.builtIn) ?? [])];
  const readersFor = (id: string) => collectionReaders(config, roles, id).map(({ name }) => name);
  const readers = collection ? readersFor(collection.id) : [];
  const role = roles.find(({ id }) => id === viewRole);
  const readable = role ? collections.filter(({ id }) => roleCanRead(config, role.id, id)) : [];
  const missing = collections.flatMap((entry) =>
    entry.sources
      .filter(({ id }) => state?.sources[id]?.state === 'missing')
      .map((source) => ({ entry, source })),
  );
  const excludes = collection?.sources.flatMap(({ exclude }) => exclude) ?? [];
  const [dropTarget, setDropTarget] = useState<'collections' | 'tree'>();
  useEffect(() => {
    registerBack(() => {
      if (sourceEdit || nameEdit) {
        setSourceEdit(undefined);
        setNameEdit(undefined);
        setFocusList(true);
      } else if (viewRole) setViewRole(undefined);
      else return false;
      return true;
    });
    return () => registerBack(null);
  }, [registerBack, nameEdit, sourceEdit, viewRole]);

  useEffect(() => {
    if (!focusList || library.saving || !config) return;
    setFocusList(false);
    (
      listRef.current?.querySelector<HTMLElement>('[aria-selected="true"]') ?? newRef.current
    )?.focus();
  }, [config, focusList, library.saving]);

  function selectCollection(id: string) {
    select(id);
    setNameEdit(undefined);
    setSourceEdit(undefined);
  }

  function editSources(collectionId: string, edit: (sources: LibrarySource[]) => LibrarySource[]) {
    return save((current) => {
      if (!current.collections.some(({ id }) => id === collectionId)) return null;
      return {
        ...current,
        collections: current.collections.map((entry) =>
          entry.id === collectionId ? { ...entry, sources: edit(entry.sources) } : entry,
        ),
      };
    });
  }

  async function saveName() {
    if (!nameEdit || busy) return;
    const editing = nameEdit;
    const { id, creating } = editing;
    const name = editing.name.trim();
    if (!name) {
      library.setError(S.enterName);
      return;
    }
    const saved = await save((current) => {
      if (!creating && !current.collections.some((entry) => entry.id === id)) return null;
      const next = creating
        ? [...current.collections, { id, name, sources: [] }]
        : current.collections.map((entry) => (entry.id === id ? { ...entry, name } : entry));
      return { ...current, collections: next };
    });
    if (saved) {
      selectCollection(id);
      setFocusList(true);
    }
  }

  function rename(entry: LibraryCollection) {
    selectCollection(entry.id);
    setViewRole(undefined);
    setNameEdit({ id: entry.id, name: entry.name });
  }

  function openCollectionMenu(
    entry: LibraryCollection,
    at: Pick<MenuState, 'x' | 'y' | 'anchor' | 'trigger'>,
    keyboard = false,
  ) {
    if (isSecondPress(menu, at)) {
      setMenu(undefined);
      return;
    }
    setMenu({
      ...at,
      keyboard,
      items: [
        { label: S.rename, hint: 'F2', onClick: () => rename(entry) },
        { label: S.delete, hint: 'Delete', danger: true, onClick: () => deleteCollection(entry) },
      ],
    });
  }

  function deleteCollection(entry: LibraryCollection) {
    setDialog({
      title: S.deleteTitle,
      message: S.deleteMessage(entry.name, readersFor(entry.id)),
      confirmLabel: S.delete,
      danger: true,
      focusCancel: true,
      onConfirm: async () => {
        const removal = removing(entry.id);
        const index = collections.findIndex(({ id }) => id === entry.id);
        const next = collections[index + 1] ?? collections[index - 1];
        let restoreRoles: string[] = [];
        let removed = entry;
        const deleted = await save((current) => {
          const existing = current.collections.find(({ id }) => id === entry.id);
          if (!existing) return null;
          removed = existing;
          restoreRoles = Object.keys(current.roleCollections).filter((id) =>
            roleCanRead(current, id, entry.id),
          );
          return {
            ...current,
            collections: current.collections.filter(({ id }) => id !== entry.id),
          };
        });
        if (deleted) {
          if (next) selectCollection(next.id);
          else select(undefined);
          pushToast({
            variant: 'info',
            message: S.deleted,
            removal,
            action: {
              label: S.undo,
              run: () =>
                void library.undo((current) => {
                  if (current.collections.some(({ id }) => id === removed.id))
                    return S.collectionRestored;
                  const roleCollections = { ...current.roleCollections };
                  for (const id of restoreRoles)
                    roleCollections[id] = [
                      ...new Set([...(roleCollections[id] ?? []), removed.id]),
                    ];
                  return {
                    ...current,
                    roleCollections,
                    collections: [...current.collections, removed],
                  };
                }),
            },
          });
        }
        setFocusList(true);
      },
    });
  }

  async function pickSource(
    entry: LibraryCollection,
    kind: LibrarySource['kind'],
    replace?: LibrarySource,
  ) {
    setChecking(true);
    announce('');
    try {
      const picked =
        kind === 'folder'
          ? await requestHost(
              (requestId) => ({ type: 'folder:pick', requestId }),
              ['folder:picked'],
              PICK_TIMEOUT_MS,
            )
          : await requestHost(
              (requestId) => ({ type: 'file:pick', requestId, title: S.addFile }),
              ['file:picked'],
              PICK_TIMEOUT_MS,
            );
      if (!picked) throw new Error(S.pickerTimeout);
      if (picked.path) await addPath(entry, picked.path, replace);
    } catch (cause) {
      library.setError(libraryError(cause));
    } finally {
      setChecking(false);
    }
  }

  async function addPath(
    entry: LibraryCollection | undefined,
    path: string,
    replace?: LibrarySource,
  ) {
    const verdict = await library.checkSource(path);
    if (!verdict) return;
    if ((!entry && verdict.kind !== 'folder') || (replace && replace.kind !== verdict.kind)) {
      library.setError(!entry ? S.dropFolderOnly : S.replacementKind);
      return;
    }
    const duplicate = entry?.sources.find(
      (source) => source.id !== replace?.id && source.path === path,
    );
    if (duplicate) {
      library.setError(S.duplicate(duplicate.name));
      return;
    }
    if (verdict.verdict === 'warning') {
      const choice = await new Promise<'add' | 'cancel' | 'another'>((resolve) =>
        setDialog({
          title: S.confirmSource,
          message: verdict.message,
          confirmLabel: S.addAnyway,
          ...(entry && {
            secondaryLabel: S.pickAnother,
            onSecondary: () => resolve('another'),
          }),
          onConfirm: () => resolve('add'),
          onCancel: () => resolve('cancel'),
          focusCancel: true,
        }),
      );
      if (choice === 'another' && entry) await pickSource(entry, verdict.kind, replace);
      if (choice !== 'add') return;
    }

    const createSource = (sources: LibrarySource[]): LibrarySource => ({
      id: `s-${idPart()}`,
      name: sourceName(path, sources),
      kind: verdict.kind,
      path,
      exclude: [],
    });
    let added: boolean;
    if (entry) {
      added = await editSources(entry.id, (sources) =>
        replace
          ? sources.map((item) => (item.id === replace.id ? locateSource(item, path) : item))
          : [...sources, createSource(sources)],
      );
    } else {
      const id = `c-${idPart()}`;
      added = await save((current) => {
        const source = createSource([]);
        return {
          ...current,
          collections: [
            ...current.collections,
            { id, name: sourceName(path, current.collections), sources: [source] },
          ],
        };
      });
      if (added) {
        setViewRole(undefined);
        selectCollection(id);
      }
    }
    if (added) {
      announce(S.added(verdict.files));
      if (entry && replace) {
        if (!role && collection?.id !== entry.id) selectCollection(entry.id);
        setFocusSource(`${entry.id}/${replace.id}/`);
      }
    }
  }

  async function drop(event: DragEvent, entry?: LibraryCollection) {
    event.preventDefault();
    setDropTarget(undefined);
    if (busy || (entry && !entry.id)) return;
    const paths = [...event.dataTransfer.files].map(pathForDroppedFile).filter(Boolean);
    setChecking(true);
    try {
      for (const path of [...new Set(paths)]) await addPath(entry, path);
    } catch (cause) {
      library.setError(libraryError(cause));
    } finally {
      setChecking(false);
    }
  }

  function dragOver(event: DragEvent, target: typeof dropTarget) {
    if (busy || !event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    setDropTarget(target);
  }

  function dragLeave(event: DragEvent) {
    if (
      !(event.relatedTarget instanceof Node) ||
      !event.currentTarget.contains(event.relatedTarget)
    )
      setDropTarget(undefined);
  }

  function editExcludes(entry: LibraryCollection, source: LibrarySource, extra?: string) {
    setSourceEdit({
      collectionId: entry.id,
      id: source.id,
      excludes: [...new Set([...source.exclude, ...(extra ? [extra] : [])])].join('\n'),
    });
  }

  useEffect(() => {
    if (!focusSource) return;
    focusTreeRow(treeScroll.current, focusSource);
    setFocusSource(undefined);
  }, [focusSource]);

  async function excludeRow(
    entry: LibraryCollection,
    source: LibrarySource,
    pattern: string,
    rowId: string,
  ) {
    const apply = (enabled: boolean) =>
      editSources(entry.id, (sources) =>
        sources.map((item) =>
          item.id === source.id ? toggleExclude(item, pattern, enabled) : item,
        ),
      );
    if (!(await apply(true))) return;
    focusTreeRow(treeScroll.current, rowId);
    pushToast({
      variant: 'info',
      message: S.excludedToast(pattern),
      action: {
        label: S.undo,
        run: () =>
          void library.undo(
            (current) => {
              const collection = current.collections.find(({ id }) => id === entry.id);
              if (!collection) return S.collectionRemoved;
              const target = collection.sources.find(({ id }) => id === source.id);
              if (!target) return S.sourceRemoved;
              if (!target.exclude.includes(pattern)) return S.exclusionRemoved;
              return {
                ...current,
                collections: current.collections.map((candidate) =>
                  candidate === collection
                    ? {
                        ...candidate,
                        sources: candidate.sources.map((item) =>
                          item === target ? toggleExclude(item, pattern, false) : item,
                        ),
                      }
                    : candidate,
                ),
              };
            },
            () => focusTreeRow(treeScroll.current, rowId),
          ),
      },
    });
  }

  const rowMenu: LibraryRowAction = (entry, source, item, event, rowId) => {
    const place = hangOn(event.currentTarget);
    if (isSecondPress(menu, place)) {
      setMenu(undefined);
      return;
    }
    const folder = item?.kind === 'folder' || item?.kind === 'skill';
    const rel = item && (item.rel || basename(source.path));
    const ext = folder
      ? undefined
      : rel
          ?.split('/')
          .at(-1)
          ?.match(/\.([^./]+)$/)?.[1];
    const pattern = rel ? rowExclude(rel, folder) : undefined;
    const sourceActions: MenuState['items'] = item?.rel
      ? []
      : [
          { label: S.editExcludes, onClick: () => editExcludes(entry, source) },
          { label: S.locate, onClick: () => void pickSource(entry, source.kind, source) },
          { label: S.removeSource, danger: true, onClick: () => void removeSource(entry, source) },
        ];
    const entryActions: MenuState['items'] = item
      ? [
          {
            label: folder ? S.excludeFolder : S.excludeFile,
            detail: pattern,
            disabled: !pattern || source.exclude.includes(pattern),
            onClick: () => {
              if (pattern) void excludeRow(entry, source, pattern, rowId);
            },
          },
          {
            label: S.excludeLike,
            disabled: !ext,
            onClick: () => {
              if (ext) editExcludes(entry, source, `**/*.${ext}`);
            },
          },
          {
            label: S.copyAgentPath,
            disabled: !!item.excluded,
            onClick: () =>
              void navigator.clipboard
                .writeText(clipboardPathText(agentPath(entry, source, item.rel)))
                .catch((error: unknown) => library.setError(libraryError(error))),
          },
        ]
      : [];
    setMenu({
      ...place,
      rowId,
      keyboard: event.detail === 0,
      items: [...sourceActions, ...entryActions],
    });
  };

  function openViewMenu(event: MouseEvent<HTMLButtonElement>) {
    const place = hangOn(event.currentTarget, 'below', 'start');
    if (isSecondPress(menu, place)) {
      setMenu(undefined);
      return;
    }
    setMenu({
      ...place,
      keyboard: event.detail === 0,
      items: roles.map(({ id, name }) => ({
        label: name,
        checked: role?.id === id,
        radio: true,
        onClick: () => {
          setNameEdit(undefined);
          setSourceEdit(undefined);
          setViewRole(id);
        },
      })),
    });
  }

  async function removeSource(entry: LibraryCollection, source: LibrarySource) {
    // Its row in the tree (../../library/library-preview.tsx).
    const removal = removingRow(`${entry.id}/${source.id}/`);
    if (!(await editSources(entry.id, (sources) => sources.filter(({ id }) => id !== source.id))))
      return;
    pushToast({
      variant: 'info',
      message: S.removed(source.name),
      removal,
      action: {
        label: S.undo,
        run: () => void library.restoreSource(entry.id, source),
      },
    });
  }

  const removing = useMovingRows(
    gridRef,
    collections.map(({ id }) => id),
    rowIdOf,
    false,
    '[data-row]',
  );

  const editCollection = config?.collections.find(({ id }) => id === sourceEdit?.collectionId);
  const editSource = editCollection?.sources.find(({ id }) => id === sourceEdit?.id);
  const browseProps = {
    statuses: state?.sources,
    revision: state?.config.rev ?? 0,
    onAction: rowMenu,
    committedSources: new Map(
      state?.config.collections.flatMap(({ sources }) =>
        sources.map((source) => [source.id, source]),
      ),
    ),
    menuRow: menu?.rowId,
    busy,
  };
  const accessLink = readers.length ? S.changeAccess : S.chooseAccess;
  const focusCollection = () =>
    (
      listRef.current?.querySelector<HTMLElement>('[aria-selected="true"]') ?? newRef.current
    )?.focus();

  return (
    <section className="settings-library" aria-label={S.title}>
      <header className="library-page-heading">
        {titled && <h2 title={S.intro}>{S.title}</h2>}
        <p className="sr-only">{S.intro}</p>
      </header>
      <div role="status" className="sr-only">
        {announcement}
      </div>
      {library.notice && <p role="status">{library.notice}</p>}
      {library.error && (
        <div className="set__field-error" role="alert">
          {library.error}{' '}
          {(library.retry || !config) && (
            <button className="btn btn--sm" type="button" onClick={library.retry ?? library.reload}>
              {S.retry}
            </button>
          )}
        </div>
      )}
      {!library.available && <p>{S.unavailable}</p>}
      {library.available && !config && !library.error && (
        <Waiting kind="rows" label={S.loading} room={216} />
      )}
      {config && (
        <div className="library-browser">
          <aside
            className="library-sidebar"
            data-drop={dropTarget === 'collections'}
            onDragOver={(event) => dragOver(event, 'collections')}
            onDragLeave={dragLeave}
            onDrop={(event) => void drop(event)}
          >
            <h3>{S.collections}</h3>
            <div className="library-collection-grid" ref={gridRef}>
              <ul
                ref={listRef}
                className="library-collections"
                role="listbox"
                aria-label={S.collections}
                style={{ gridRow: `1 / span ${Math.max(1, collections.length + Number(!!draft))}` }}
              >
                {collections.map((entry, index) => {
                  const canRead = !role || roleCanRead(config, role.id, entry.id);
                  const isMissing = missing.some(({ entry: problem }) => problem.id === entry.id);
                  return (
                    <li
                      key={entry.id}
                      data-row={entry.id}
                      className="library-collection-row"
                      role="option"
                      aria-selected={entry.id === collection?.id}
                      tabIndex={entry.id === collection?.id ? 0 : -1}
                      onClick={() => selectCollection(entry.id)}
                      onContextMenu={(event) => {
                        event.preventDefault();
                        if (!busy)
                          openCollectionMenu(entry, { x: event.clientX, y: event.clientY });
                      }}
                      onKeyDown={(event) => {
                        const next = {
                          ArrowUp: index - 1,
                          ArrowDown: index + 1,
                          Home: 0,
                          End: collections.length - 1,
                        }[event.key];
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault();
                          selectCollection(entry.id);
                        } else if (next !== undefined) {
                          event.preventDefault();
                          const target = Math.max(0, Math.min(collections.length - 1, next));
                          selectCollection(collections[target].id);
                          listRef.current
                            ?.querySelectorAll<HTMLElement>('[role="option"]')
                            [target]?.focus();
                        } else if (!busy && (event.key === 'F2' || event.key === 'Delete')) {
                          event.preventDefault();
                          if (event.key === 'F2') rename(entry);
                          else deleteCollection(entry);
                        } else if (
                          !busy &&
                          (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey))
                        ) {
                          event.preventDefault();
                          const rect = event.currentTarget.getBoundingClientRect();
                          openCollectionMenu(entry, { x: rect.left, y: rect.bottom }, true);
                        }
                      }}
                    >
                      <span className="library-collection-name">
                        <strong>{entry.name}</strong>
                        <small>{S.files(collectionFileCount(entry, state?.sources))}</small>
                      </span>
                      <small>
                        {canRead
                          ? readersFor(entry.id).join(' · ') || S.noReadersShort
                          : S.roleCantRead(role?.name ?? '')}
                      </small>
                      {isMissing && <span className="library-tag">{S.sourceMissing}</span>}
                    </li>
                  );
                })}
                {draft && (
                  <li role="option" aria-selected="true" className="library-collection-row">
                    <strong>{draft.name || S.untitled}</strong>
                    <small>{S.noReadersShort}</small>
                  </li>
                )}
              </ul>
              {collections.map((entry, index) => (
                <div
                  key={entry.id}
                  data-row={entry.id}
                  className="library-collection-actions"
                  data-selected={entry.id === collection?.id}
                  style={{ gridRow: index + 1 }}
                >
                  <button
                    className="iconbtn library-more"
                    type="button"
                    aria-label={S.collectionActions(entry.name)}
                    aria-hidden="true"
                    tabIndex={-1}
                    aria-haspopup="menu"
                    disabled={busy}
                    onClick={(event) =>
                      openCollectionMenu(entry, hangOn(event.currentTarget), event.detail === 0)
                    }
                  >
                    ⋯
                  </button>
                </div>
              ))}
            </div>
            <footer className="library-sidebar-footer">
              <button
                title={S.dropFolderHint}
                ref={newRef}
                className="btn btn--sm"
                type="button"
                disabled={busy}
                onClick={() => {
                  setViewRole(undefined);
                  setSourceEdit(undefined);
                  setNameEdit({ id: `c-${idPart()}`, name: S.untitled, creating: true });
                }}
              >
                {S.newCollection}
              </button>
            </footer>
          </aside>
          <section
            ref={detailRef}
            className="library-detail"
            aria-label={role ? S.viewingAs(role.name) : (collection?.name ?? S.browserLabel)}
          >
            <header className="library-detail-header">
              <div className="library-detail-title">
                {role ? (
                  <h3>
                    {S.viewingAs(role.name)} <span className="library-tag">{S.viewAs}</span>
                  </h3>
                ) : nameEdit ? (
                  <form
                    onSubmit={(event) => {
                      event.preventDefault();
                      void saveName();
                    }}
                  >
                    <input
                      className="modal__input"
                      aria-label={S.collectionName}
                      autoFocus
                      onFocus={(event) => event.currentTarget.select()}
                      required
                      readOnly={busy}
                      maxLength={LIBRARY_LIMITS.nameMax}
                      value={nameEdit.name}
                      onChange={(event) => setNameEdit({ ...nameEdit, name: event.target.value })}
                    />
                    <button className="sr-only" type="submit" disabled={busy}>
                      {S.save}
                    </button>
                  </form>
                ) : (
                  collection && <h3>{collection.name}</h3>
                )}
                {role ? (
                  <p className="set__desc">
                    {S.viewSummary(
                      role.name,
                      readable.length,
                      readable.reduce(
                        (sum, entry) => sum + collectionFileCount(entry, state?.sources),
                        0,
                      ),
                    )}
                  </p>
                ) : (
                  collection && (
                    <>
                      <p className="set__desc">
                        {S.sources(collection.sources.length)} ·{' '}
                        {S.files(collectionFileCount(collection, state?.sources))}
                      </p>
                      <p className="library-readers">
                        {readers.length ? (
                          <>
                            {S.readBy} <strong>{new Intl.ListFormat('en').format(readers)}</strong>
                          </>
                        ) : (
                          S.noReaders
                        )}
                        {collection.id && (
                          <>
                            {' '}
                            ·{' '}
                            <button
                              className="permissions-drawer__link"
                              type="button"
                              aria-expanded={editing === collection.id}
                              onClick={() =>
                                editRoles(editing === collection.id ? '' : collection.id)
                              }
                            >
                              {accessLink}
                            </button>
                          </>
                        )}
                      </p>
                      {editing === collection.id &&
                        roles.map((r) => (
                          <label key={r.id}>
                            <input
                              type="checkbox"
                              disabled={busy}
                              checked={roleCanRead(config, r.id, collection.id)}
                              onChange={(e) => {
                                const enabled = e.target.checked;
                                void save((current) => {
                                  const ids = new Set(current.roleCollections[r.id]);
                                  if (enabled) ids.add(collection.id);
                                  else ids.delete(collection.id);
                                  return {
                                    ...current,
                                    roleCollections: {
                                      ...current.roleCollections,
                                      [r.id]: [...ids],
                                    },
                                  };
                                });
                              }}
                            />
                            {r.name}
                          </label>
                        ))}
                    </>
                  )
                )}
              </div>
              <div className="library-toolbar">
                <button
                  className="btn btn--sm"
                  type="button"
                  aria-haspopup="menu"
                  onClick={openViewMenu}
                >
                  {role ? S.viewAsRoleMenu(role.name) : S.viewAsMenu}
                </button>
                {role ? (
                  <button
                    className="btn btn--sm"
                    type="button"
                    onClick={() => setViewRole(undefined)}
                  >
                    {S.exitView}
                  </button>
                ) : (
                  collection && (
                    <>
                      <button
                        className="btn btn--sm"
                        type="button"
                        disabled={busy || !collection.id}
                        onClick={() => void pickSource(collection, 'folder')}
                      >
                        {S.addFolder}
                      </button>
                      <button
                        className="btn btn--sm"
                        type="button"
                        disabled={busy || !collection.id}
                        onClick={() => void pickSource(collection, 'file')}
                      >
                        {S.addFile}
                      </button>
                      <button
                        className="iconbtn library-more"
                        type="button"
                        aria-label={S.actionsLabel}
                        aria-haspopup="menu"
                        disabled={busy || !collection.id}
                        onClick={(event) =>
                          openCollectionMenu(
                            collection,
                            hangOn(event.currentTarget),
                            event.detail === 0,
                          )
                        }
                      >
                        ⋯
                      </button>
                    </>
                  )
                )}
              </div>
            </header>
            {missing.length > 0 && (
              <section className="library-problems" aria-label={S.problemsLabel}>
                <strong>
                  <IconWarning size={13} /> {missing.length}{' '}
                  {missing.length === 1 ? S.problem : S.problems}
                </strong>
                {missing.map(({ entry, source }) => {
                  const names = readersFor(entry.id);
                  return (
                    <div key={source.id} className="library-problem">
                      <span>
                        <strong>{entry.name}</strong> · {S.sourceLabel} <code>{source.path}</code>{' '}
                        {S.isMissing}
                        {names.length > 0 && S.missingReaders(entry.name, names)}
                      </span>
                      <div className="library-problem-actions">
                        <button
                          className="btn btn--sm"
                          type="button"
                          disabled={busy}
                          onClick={() => void pickSource(entry, source.kind, source)}
                        >
                          {S.locate}
                        </button>
                        <button
                          className="btn btn--sm"
                          type="button"
                          disabled={busy}
                          onClick={() => void removeSource(entry, source)}
                        >
                          {S.removeSource}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </section>
            )}
            <div
              ref={treeScroll}
              className="library-tree-scroll"
              data-drop={dropTarget === 'tree'}
              onDragOver={role || !collection?.id ? undefined : (event) => dragOver(event, 'tree')}
              onDragLeave={dragLeave}
              onDrop={role || !collection?.id ? undefined : (event) => void drop(event, collection)}
            >
              <LibraryTree>
                <colgroup>
                  <col />
                  <col />
                  <col />
                  <col />
                </colgroup>
                <thead>
                  <tr>
                    <th scope="col">{S.columnName}</th>
                    <th scope="col">{S.columnAgents}</th>
                    <th scope="col">{S.columnFiles}</th>
                    <th scope="col">{S.columnShared}</th>
                  </tr>
                </thead>
                <tbody>
                  {role
                    ? [
                        ...readable,
                        ...collections.filter((entry) => !readable.includes(entry)),
                      ].map((entry) => (
                        <LibraryPreview
                          key={`${role.id}/${entry.id}`}
                          collection={entry}
                          {...browseProps}
                          view={{ role: role.name, readable: readable.includes(entry) }}
                        />
                      ))
                    : collection && (
                        <LibraryPreview
                          key={collection.id}
                          collection={collection}
                          {...browseProps}
                        />
                      )}
                </tbody>
              </LibraryTree>
              {!role && !collection?.sources.length && (
                <div className="library-drop-zone">{collection ? S.emptyDrop : S.emptyLibrary}</div>
              )}
            </div>
            {sourceEdit && editCollection && editSource && (
              <form
                className="library-excludes"
                onSubmit={async (event) => {
                  event.preventDefault();
                  const exclude = sourceEdit.excludes
                    .split('\n')
                    .map((line) => line.trim())
                    .filter(Boolean);
                  if (
                    await editSources(editCollection.id, (sources) =>
                      sources.map((item) =>
                        item.id === editSource.id ? { ...item, exclude } : item,
                      ),
                    )
                  ) {
                    setSourceEdit(undefined);
                    focusCollection();
                  }
                }}
              >
                <label>
                  {S.excludes} · {editSource.name}
                  <textarea
                    className="modal__input"
                    rows={3}
                    autoFocus
                    value={sourceEdit.excludes}
                    onChange={(event) =>
                      setSourceEdit({ ...sourceEdit, excludes: event.target.value })
                    }
                  />
                </label>
                <div className="library-toolbar">
                  <button
                    className="btn btn--sm"
                    type="button"
                    onClick={() => {
                      setSourceEdit(undefined);
                      focusCollection();
                    }}
                  >
                    {S.cancel}
                  </button>
                  <button className="btn btn--sm btn--primary" type="submit" disabled={busy}>
                    {S.save}
                  </button>
                </div>
              </form>
            )}
            <footer className="library-footer">
              {!role && collection && (
                <span>
                  {S.excludesLabel} · {excludes.join(', ') || S.noExcludes}
                  {collection.sources.length > 0 && (
                    <>
                      {' '}
                      ·{' '}
                      <button
                        type="button"
                        className="permissions-drawer__link"
                        disabled={busy}
                        onClick={(event) => {
                          if (collection.sources.length === 1)
                            editExcludes(collection, collection.sources[0]);
                          else {
                            const place = hangOn(event.currentTarget, 'below', 'start');
                            if (isSecondPress(menu, place)) return setMenu(undefined);
                            setMenu({
                              ...place,
                              keyboard: event.detail === 0,
                              heading: { title: S.chooseSource },
                              items: collection.sources.map((source) => ({
                                label: source.name,
                                onClick: () => editExcludes(collection, source),
                              })),
                            });
                          }
                        }}
                      >
                        {S.addPattern}
                      </button>
                    </>
                  )}
                </span>
              )}
              {checking && (
                <span className="drop-line" role="status">
                  <IconWorking size={12} />
                  {S.check}
                </span>
              )}
            </footer>
          </section>
        </div>
      )}
      {menu && (
        <ContextMenu
          menu={menu}
          minWidth={menu.rowId ? ROW_MENU_MIN_WIDTH : undefined}
          onClose={() => setMenu(undefined)}
        />
      )}
      {dialog && <ConfirmDialog state={dialog} onClose={() => setDialog(undefined)} />}
    </section>
  );
}
