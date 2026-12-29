import type { Profile } from '@conduit/workspace/conduit-mcp/policy-types';
import { useId } from 'react';
import { IconWorking } from '../loading/loading';
import { pushToast } from '../overlays/toast-store';
import { collectionFileCount, roleCanRead, setRoleCollection } from './library-browser';
import { useLibraryState } from './library-state';
import { LIBRARY_STR as S } from './library-strings';
import '../components/loading-places.css';

export function LibraryRoleAccess({
  role,
  onOpenLibrary,
  disabled = false,
}: {
  role: Pick<Profile, 'id' | 'name'>;
  onOpenLibrary?(): void;
  disabled?: boolean;
}) {
  const title = useId();
  const helper = useId();
  const library = useLibraryState();
  const { config, state, save } = library;
  const hint = library.available ? S.roleCollectionsHint : S.unavailable;
  const collections = [...(config?.collections ?? [])].sort((a, b) => a.name.localeCompare(b.name));
  const loading = !library.notice && library.available && !config && !library.error;
  const status = library.notice || (loading ? S.loading : '');

  async function change(id: string, name: string, enabled: boolean) {
    const apply = (value: boolean) =>
      save((current) => setRoleCollection(current, role.id, id, value));
    if (!(await apply(enabled))) return;
    pushToast({
      variant: 'info',
      message: S.roleAccessChanged(role.name, name, enabled),
      action: {
        label: S.undo,
        run: () =>
          void library.undo((current) => {
            if (!current.collections.some((collection) => collection.id === id))
              return S.collectionRemoved;
            if (roleCanRead(current, role.id, id) !== enabled) return S.accessRestored;
            return setRoleCollection(current, role.id, id, !enabled) ?? S.collectionRemoved;
          }),
      },
    });
  }

  return (
    <section className="library-role-access" aria-labelledby={title} aria-describedby={helper}>
      <span id={title} className="permissions-drawer__groupname" title={hint}>
        {S.roleCollectionsTitle}
      </span>
      <span id={helper} className="sr-only">
        {hint}
      </span>
      <div className={loading ? 'set__desc drop-line' : 'set__desc'} role="status">
        {loading && <IconWorking size={12} />}
        {status}
      </div>
      {library.error && (
        <div className="set__field-error" role="alert">
          {library.error}{' '}
          {(library.retry || !config) && (
            <button
              className="btn btn--sm"
              type="button"
              onClick={library.retry ?? library.reload}
              disabled={disabled}
            >
              {S.retry}
            </button>
          )}
        </div>
      )}
      {config &&
        (collections.length ? (
          <div
            className="library-checklist"
            role="group"
            aria-labelledby={title}
            aria-describedby={helper}
          >
            {collections.map((collection) => (
              <label className="library-checklist-row" key={collection.id}>
                <input
                  type="checkbox"
                  checked={roleCanRead(config, role.id, collection.id)}
                  disabled={disabled || library.saving}
                  onChange={(event) =>
                    void change(collection.id, collection.name, event.target.checked)
                  }
                  aria-label={collection.name}
                />
                <span>{collection.name}</span>
                <small>{S.files(collectionFileCount(collection, state?.sources))}</small>
              </label>
            ))}
          </div>
        ) : (
          <>
            <small>{S.noCollectionsYet}</small>
            {onOpenLibrary && (
              <button
                className="permissions-drawer__link library-role-access__activity"
                type="button"
                onClick={onOpenLibrary}
              >
                {S.openLibrary}
              </button>
            )}
          </>
        ))}
      <small>{S.guestsNeverRead}</small>
    </section>
  );
}
