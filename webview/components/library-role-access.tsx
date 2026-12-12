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
  const library = useLibraryState();
  const { config } = library;
  const collections = [...(config?.collections ?? [])].sort((a, b) => a.name.localeCompare(b.name));
  const selected = config?.roleCollections[role.id] ?? [];
  return (
    <section className="settings-links__detail-group" aria-labelledby={title}>
      <span id={title} className="permissions-drawer__groupname">
        {S.roleCollectionsTitle}
      </span>
      <small>{S.roleCollectionsHint}</small>
      {library.notice && <small role="status">{library.notice}</small>}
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
      {library.available && !config && !library.error && <small role="status">{S.loading}</small>}
      {config &&
        (collections.length ? (
          <>
            {!selected.length && <small>{S.noRoleCollections}</small>}
            <LibraryCollectionChips
              owner={role.name}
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
            <small>{S.noCollectionsYet}</small>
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
