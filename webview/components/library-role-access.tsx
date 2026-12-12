import { useId } from 'react';
import type { Profile } from '../../src/conduit-mcp/policy-types';
import { useLibraryState } from '../library-state';
import { LIBRARY_STR as S } from '../library-strings';
import { LibraryCollectionChips } from './library-collection-chips';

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
  const empty = useId();
  const library = useLibraryState();
  const { config } = library;
  const collections = [...(config?.collections ?? [])].sort((a, b) => a.name.localeCompare(b.name));
  const selected = (config?.roleCollections[role.id] ?? []).filter((id) =>
    collections.some((collection) => collection.id === id),
  );
  const status =
    library.notice || (library.available && !config && !library.error ? S.loading : '');
  return (
    <section className="settings-links__detail-group" aria-labelledby={title}>
      <span id={title} className="permissions-drawer__groupname">
        {S.roleCollectionsTitle}
      </span>
      <div>
        <small id={helper}>{S.roleCollectionsHint}</small>
        <div className="set__desc" role="status">
          {status}
        </div>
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
      {!library.available && <small>{S.unavailable}</small>}
      {config &&
        (collections.length ? (
          <>
            {!selected.length && <small id={empty}>{S.noRoleCollections}</small>}
            <LibraryCollectionChips
              owner={role.name}
              describedBy={selected.length ? helper : `${helper} ${empty}`}
              collections={collections}
              selected={selected}
              disabled={disabled || library.saving}
              onChange={(change) => {
                // Collection access is Library config, so built-in roles need no policy review.
                void library.save((current) => ({
                  ...current,
                  roleCollections: {
                    ...current.roleCollections,
                    [role.id]: change(current.roleCollections[role.id] ?? []).filter((id) =>
                      current.collections.some((collection) => collection.id === id),
                    ),
                  },
                }));
              }}
            />
          </>
        ) : (
          <>
            <small id={empty}>{S.noCollectionsYet}</small>
            {onOpenLibrary && (
              <button
                className="permissions-drawer__link settings-links__activity"
                type="button"
                onClick={onOpenLibrary}
              >
                {S.openLibrary}
              </button>
            )}
          </>
        ))}
    </section>
  );
}
