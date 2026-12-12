import { useEffect, useRef, useState } from 'react';
import {
  LIBRARY_LIMITS,
  type LibraryCollection,
  type LibrarySource,
} from '../../src/contracts/library';
import { visibleLink } from '../guest-links-view-model';
import { requestHost } from '../host-request';
import { IconWarning } from '../icons';
import { libraryError, useLibraryState } from '../library-state';
import { LIBRARY_STR as S } from '../library-strings';
import { useNetworkState } from '../network-store';
import { pushToast } from '../toast-store';
import { ConfirmDialog, type ConfirmState } from './confirm-dialog';
import { ContextMenu, type MenuState } from './context-menu';
import { LibraryMachineDefaults } from './library-machine-defaults';
import { LibraryPreview } from './library-preview';

const PICK_TIMEOUT_MS = 30 * 60_000;
const idPart = () => crypto.randomUUID().slice(0, 8);
const basename = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? 'Folder';

function sourceName(path: string, sources: LibrarySource[]): string {
  const base = basename(path).replace(/^\.+/, '').slice(0, LIBRARY_LIMITS.nameMax) || 'Source';
  const used = new Set(sources.map((source) => source.name.toLowerCase()));
  let candidate = base;
  for (let counter = 2; used.has(candidate.toLowerCase()); counter++) {
    const suffix = ` (${counter})`;
    candidate = base.slice(0, LIBRARY_LIMITS.nameMax - suffix.length) + suffix;
  }
  return candidate;
}

export function LibrarySettings() {
  const library = useLibraryState();
  const { config, state, save } = library;
  const network = useNetworkState();
  const [selected, select] = useState<string>();
  const [nameEdit, setNameEdit] = useState<{ id?: string; name: string }>();
  const [sourceEdit, setSourceEdit] = useState<{ id: string; excludes: string }>();
  const [menu, setMenu] = useState<MenuState>();
  const [dialog, setDialog] = useState<ConfirmState>();
  const [checking, setChecking] = useState(false);
  const [preview, setPreview] = useState(false);
  const [announcement, announce] = useState('');
  const [focusAfterDelete, setFocusAfterDelete] = useState(false);
  const listRef = useRef<HTMLUListElement>(null);
  const newRef = useRef<HTMLButtonElement>(null);

  const collections = [...(config?.collections ?? [])].sort((a, b) => a.name.localeCompare(b.name));
  const collection = collections.find(({ id }) => id === selected) ?? collections[0];
  const busy = library.saving || checking;
  const guests = network?.links.filter((link) => link.trust === 'guest' && visibleLink(link)) ?? [];
  const machines = [
    { id: 'local', name: S.thisMachine, guest: false },
    ...(network?.machines ?? [])
      .filter((machine) => !guests.some((guest) => guest.machineId === machine.machine_id))
      .map((machine) => ({ id: machine.machine_id, name: machine.machine, guest: false })),
    ...guests.map((guest) => ({ id: guest.machineId, name: guest.name, guest: true })),
  ];

  useEffect(() => {
    if (!focusAfterDelete || library.saving) return;
    setFocusAfterDelete(false);
    (
      listRef.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]') ?? newRef.current
    )?.focus();
  }, [focusAfterDelete, library.saving]);

  function selectCollection(id: string) {
    select(id);
    setNameEdit(undefined);
    setSourceEdit(undefined);
    setPreview(false);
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
    if (!nameEdit) return;
    const editing = nameEdit;
    const id = editing.id ?? `c-${idPart()}`;
    const name = editing.name.trim();
    const saved = await save((current) => {
      if (editing.id && !current.collections.some((entry) => entry.id === id)) return null;
      const next = editing.id
        ? current.collections.map((entry) => (entry.id === id ? { ...entry, name } : entry))
        : [...current.collections, { id, name, sources: [] }];
      return { ...current, collections: next };
    });
    if (saved) selectCollection(id);
  }

  function rename(entry: LibraryCollection) {
    selectCollection(entry.id);
    setNameEdit({ id: entry.id, name: entry.name });
  }

  function openCollectionMenu(entry: LibraryCollection, x: number, y: number, keyboard = false) {
    setMenu({
      x,
      y,
      keyboard,
      items: [
        { label: S.rename, hint: 'F2', onClick: () => rename(entry) },
        { label: S.delete, hint: 'Delete', danger: true, onClick: () => deleteCollection(entry) },
      ],
    });
  }

  function deleteCollection(entry: LibraryCollection) {
    const usage = state?.usage[entry.id];
    setDialog({
      title: S.deleteTitle,
      message: S.deleteMessage(entry.name, usage?.machines.length ?? 0, usage?.sessions ?? 0),
      confirmLabel: S.delete,
      danger: true,
      focusCancel: true,
      onConfirm: async () => {
        const index = collections.findIndex(({ id }) => id === entry.id);
        const next = collections[index + 1] ?? collections[index - 1];
        const deleted = await save((current) => ({
          ...current,
          collections: current.collections.filter(({ id }) => id !== entry.id),
          machineDefaults: Object.fromEntries(
            Object.entries(current.machineDefaults).map(([machine, ids]) => [
              machine,
              ids.filter((id) => id !== entry.id),
            ]),
          ),
        }));
        if (deleted) {
          if (next) selectCollection(next.id);
          else select(undefined);
          announce(S.deleted);
        }
        setFocusAfterDelete(true);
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
      const path = picked.path;
      if (!path) return;
      const verdict = await library.checkSource(path);
      if (!verdict) return;
      const duplicate = entry.sources.find(
        (source) => source.id !== replace?.id && source.path === path,
      );
      if (duplicate) {
        library.setError(S.duplicate(duplicate.name));
        return;
      }
      const add = async () => {
        const added = await editSources(entry.id, (sources) => {
          const source: LibrarySource = {
            id: replace?.id ?? `s-${idPart()}`,
            name: replace?.name ?? sourceName(path, sources),
            kind: verdict.kind,
            path,
            exclude: replace?.exclude ?? [],
          };
          return replace
            ? sources.map((item) => (item.id === replace.id ? source : item))
            : [...sources, source];
        });
        if (added) announce(S.added(verdict.files));
      };
      if (verdict.verdict === 'warning') {
        setDialog({
          title: S.confirmSource,
          message: verdict.message,
          confirmLabel: S.addAnyway,
          secondaryLabel: S.pickAnother,
          onSecondary: () => void pickSource(entry, kind, replace),
          onConfirm: () => void add(),
          focusCancel: true,
        });
      } else {
        await add();
      }
    } catch (cause) {
      library.setError(libraryError(cause));
    } finally {
      setChecking(false);
    }
  }

  async function removeSource(entry: LibraryCollection, source: LibrarySource) {
    if (!(await editSources(entry.id, (sources) => sources.filter(({ id }) => id !== source.id))))
      return;
    pushToast({
      variant: 'info',
      message: S.removed(source.name),
      action: {
        label: S.undo,
        run: () =>
          void editSources(entry.id, (sources) =>
            sources.some(({ id }) => id === source.id) ? sources : [...sources, source],
          ),
      },
    });
  }

  return (
    <section className="settings-links settings-library" aria-label={S.title}>
      <h2>{S.title}</h2>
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
        <div className="mcpmsg-skeleton" role="status" aria-label={S.loading}>
          <span className="mcpmsg-skeleton__row" />
          <span className="mcpmsg-skeleton__row" />
        </div>
      )}
      {config && (
        <>
          <section className="settings-links__detail" aria-label={S.collections}>
            <header className="settings-links__detail-row">
              <div className="set__label">
                <h3>{S.collections}</h3>
                {!collections.length && <span className="set__desc">{S.intro}</span>}
              </div>
              <button
                ref={newRef}
                type="button"
                className="btn btn--primary"
                disabled={busy}
                onClick={() => setNameEdit({ name: '' })}
              >
                {S.newCollection}
              </button>
            </header>
            {collections.length > 0 && (
              <ul
                ref={listRef}
                className="settings-links__list"
                role="listbox"
                aria-label={S.collections}
              >
                {collections.map((entry, index) => {
                  const usage = state?.usage[entry.id];
                  const files = entry.sources.reduce(
                    (total, source) => total + (state?.sources[source.id]?.files ?? 0),
                    0,
                  );
                  return (
                    <li key={entry.id} role="presentation">
                      <button
                        type="button"
                        className="settings-links__row library-collection-row"
                        role="option"
                        aria-selected={entry.id === collection?.id}
                        tabIndex={entry.id === collection?.id ? 0 : -1}
                        onClick={() => selectCollection(entry.id)}
                        onDoubleClick={() => {
                          if (!busy) rename(entry);
                        }}
                        onContextMenu={(event) => {
                          event.preventDefault();
                          if (!busy) openCollectionMenu(entry, event.clientX, event.clientY);
                        }}
                        onKeyDown={(event) => {
                          if (
                            !busy &&
                            (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey))
                          ) {
                            event.preventDefault();
                            const rect = event.currentTarget.getBoundingClientRect();
                            openCollectionMenu(entry, rect.left, rect.bottom, true);
                            return;
                          }
                          const movement = {
                            ArrowUp: index - 1,
                            ArrowDown: index + 1,
                            Home: 0,
                            End: collections.length - 1,
                          }[event.key];
                          if (movement !== undefined) {
                            event.preventDefault();
                            const next = Math.max(0, Math.min(collections.length - 1, movement));
                            selectCollection(collections[next].id);
                            listRef.current
                              ?.querySelectorAll<HTMLButtonElement>('[role="option"]')
                              [next]?.focus();
                          } else if (!busy && (event.key === 'F2' || event.key === 'Delete')) {
                            event.preventDefault();
                            if (event.key === 'F2') rename(entry);
                            else deleteCollection(entry);
                          }
                        }}
                      >
                        <bdi className="connection-row__name">{entry.name}</bdi>
                        <span className="set__desc">
                          {S.sources(entry.sources.length)} · {S.files(files)} ·{' '}
                          {S.machines(usage?.machines.length ?? 0)} ·{' '}
                          {S.sessions(usage?.sessions ?? 0)}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            {nameEdit && (
              <form
                className="settings-links__detail-row library-actions"
                onSubmit={(event) => {
                  event.preventDefault();
                  void saveName();
                }}
              >
                <label className="set__label">
                  {S.collectionName}
                  <input
                    className="modal__input"
                    autoFocus
                    required
                    maxLength={LIBRARY_LIMITS.nameMax}
                    value={nameEdit.name}
                    onChange={(event) => setNameEdit({ ...nameEdit, name: event.target.value })}
                  />
                </label>
                <button type="submit" className="btn btn--primary" disabled={busy}>
                  {S.save}
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() => setNameEdit(undefined)}
                >
                  {S.cancel}
                </button>
              </form>
            )}
          </section>
          {collection && (
            <section className="settings-links__detail" aria-label={collection.name}>
              <header className="settings-links__detail-row">
                <h3>{collection.name}</h3>
                <div className="settings-links__detail-actions library-actions">
                  <button
                    className="btn btn--sm"
                    type="button"
                    disabled={busy}
                    onClick={() => rename(collection)}
                  >
                    {S.rename}
                  </button>
                  <button
                    className="btn btn--sm"
                    type="button"
                    disabled={busy}
                    onClick={() => deleteCollection(collection)}
                  >
                    {S.delete}
                  </button>
                </div>
              </header>
              {!collection.sources.length && <p>{S.empty}</p>}
              {collection.sources.map((source) => {
                const status = state?.sources[source.id];
                const files = status?.files ?? 0;
                return (
                  <div
                    className="settings-links__detail-group"
                    key={source.id}
                    role="group"
                    aria-label={source.name}
                  >
                    <div className="settings-links__detail-row library-actions">
                      <div className="library-source-name">
                        <strong>{source.name}</strong>
                        <small title={source.path}>{source.path}</small>
                        <small role={status?.state === 'missing' ? 'status' : undefined}>
                          {status?.state === 'missing' ? (
                            <>
                              <IconWarning size={12} /> {S.missing(source.kind)}
                            </>
                          ) : status?.capped ? (
                            S.capped
                          ) : status?.state === 'ok' ? (
                            S.files(files)
                          ) : (
                            S.scanning(files)
                          )}
                        </small>
                      </div>
                      <div className="settings-links__detail-actions library-actions">
                        {status?.state === 'missing' && (
                          <button
                            className="btn btn--sm"
                            type="button"
                            disabled={busy}
                            onClick={() => void pickSource(collection, source.kind, source)}
                          >
                            {S.locate}
                          </button>
                        )}
                        <button
                          className="btn btn--sm"
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            setSourceEdit({ id: source.id, excludes: source.exclude.join('\n') })
                          }
                        >
                          {S.editExcludes}
                        </button>
                        <button
                          className="btn btn--sm"
                          type="button"
                          disabled={busy}
                          onClick={() => void removeSource(collection, source)}
                        >
                          {S.remove}
                        </button>
                      </div>
                    </div>
                    {sourceEdit?.id === source.id && (
                      <form
                        onSubmit={async (event) => {
                          event.preventDefault();
                          const exclude = sourceEdit.excludes
                            .split('\n')
                            .map((line) => line.trim())
                            .filter(Boolean);
                          if (
                            await editSources(collection.id, (sources) =>
                              sources.map((item) =>
                                item.id === source.id ? { ...item, exclude } : item,
                              ),
                            )
                          )
                            setSourceEdit(undefined);
                        }}
                      >
                        <label className="library-excludes">
                          {S.excludes}
                          <textarea
                            className="modal__input"
                            autoFocus
                            rows={3}
                            value={sourceEdit.excludes}
                            onChange={(event) =>
                              setSourceEdit({ id: source.id, excludes: event.target.value })
                            }
                          />
                        </label>
                        <div className="settings-links__detail-actions">
                          <button
                            className="btn"
                            type="button"
                            onClick={() => setSourceEdit(undefined)}
                          >
                            {S.cancel}
                          </button>
                          <button className="btn btn--primary" type="submit" disabled={busy}>
                            {S.save}
                          </button>
                        </div>
                      </form>
                    )}
                  </div>
                );
              })}
              <div className="settings-links__detail-actions library-actions">
                {checking && <small role="status">{S.check}</small>}
                <button
                  className="btn"
                  type="button"
                  disabled={busy}
                  onClick={() => void pickSource(collection, 'folder')}
                >
                  {S.addFolder}
                </button>
                <button
                  className="btn"
                  type="button"
                  disabled={busy}
                  onClick={() => void pickSource(collection, 'file')}
                >
                  {S.addFile}
                </button>
                <button
                  className="btn"
                  type="button"
                  disabled={!collection.sources.length}
                  aria-expanded={preview}
                  onClick={() => setPreview(!preview)}
                >
                  {S.preview}
                </button>
              </div>
              {preview && collection.sources.length > 0 && (
                <LibraryPreview collection={collection} revision={state?.config.rev ?? 0} />
              )}
            </section>
          )}
          <LibraryMachineDefaults
            machines={machines}
            collections={collections}
            config={config}
            ceilings={state?.ceilings}
            disabled={busy}
            onChange={(machine, change) =>
              void save((current) => ({
                ...current,
                machineDefaults: {
                  ...current.machineDefaults,
                  [machine]: change(current.machineDefaults[machine] ?? []).filter((id) =>
                    current.collections.some((entry) => entry.id === id),
                  ),
                },
              }))
            }
          />
        </>
      )}
      {menu && <ContextMenu menu={menu} onClose={() => setMenu(undefined)} />}
      {dialog && <ConfirmDialog state={dialog} onClose={() => setDialog(undefined)} />}
    </section>
  );
}
