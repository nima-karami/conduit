import { type KeyboardEvent, useEffect, useId, useRef, useState } from 'react';
import {
  LIBRARY_LIMITS,
  type LibraryCollection,
  type PreviewEntry,
} from '../../src/contracts/library';
import { libraryBridge } from '../bridge';
import { IconChevron, IconWarning } from '../icons';
import { libraryError } from '../library-state';
import { LIBRARY_STR as S } from '../library-strings';
import { Toggle } from './toggle';

type Load = { entries: PreviewEntry[] } | { error: string };

export function LibraryPreview({
  collection,
  revision,
}: {
  collection: LibraryCollection;
  revision: number;
}) {
  const id = useId();
  const tree = useRef<HTMLUListElement>(null);
  const [excluded, showExcluded] = useState(false);
  const [focused, setFocused] = useState<{ key: string; revision: number }>();
  const sources = [...collection.sources].sort((a, b) => a.name.localeCompare(b.name));
  const active = focused?.revision === revision ? focused.key : `${sources[0]?.id}/`;
  const rootOverflow = sources.length - LIBRARY_LIMITS.browsePage;

  function navigate(event: KeyboardEvent<HTMLUListElement>) {
    if (!(event.target instanceof HTMLButtonElement)) return;
    const items = Array.from(
      tree.current?.querySelectorAll<HTMLButtonElement>('[role="treeitem"]') ?? [],
    );
    const index = items.indexOf(event.target);
    const treeItem = event.target;
    const expanded = treeItem.getAttribute('aria-expanded');
    let destination: HTMLButtonElement | undefined;
    switch (event.key) {
      case 'ArrowDown':
        destination = items[index + 1];
        break;
      case 'ArrowUp':
        destination = items[index - 1];
        break;
      case 'Home':
        destination = items[0];
        break;
      case 'End':
        destination = items.at(-1);
        break;
      case 'ArrowRight':
        if (expanded === 'false') treeItem.click();
        else if (
          expanded === 'true' &&
          Number(items[index + 1]?.getAttribute('aria-level')) >
            Number(treeItem.getAttribute('aria-level'))
        ) {
          destination = items[index + 1];
        }
        break;
      case 'ArrowLeft':
        if (expanded === 'true') treeItem.click();
        else {
          const parent = treeItem
            .closest('ul[role="group"]')
            ?.parentElement?.querySelector<HTMLButtonElement>(':scope > [role="treeitem"]');
          parent?.focus();
        }
        break;
      default:
        return;
    }
    event.preventDefault();
    destination?.focus();
  }

  return (
    <section className="settings-links__detail-group" aria-labelledby={id}>
      <div className="settings-links__detail-row">
        <h4 id={id}>{S.previewTitle}</h4>
        <div className="set__control">
          <span id={`${id}-excluded`}>{S.showExcluded}</span>
          <Toggle value={excluded} onChange={showExcluded} labelledBy={`${id}-excluded`} />
        </div>
      </div>
      <ul
        ref={tree}
        role="tree"
        aria-labelledby={id}
        onKeyDown={navigate}
        onFocus={(event) => {
          if (!(event.target instanceof HTMLButtonElement)) return;
          const key = event.target.dataset.treeKey;
          if (key) setFocused({ key, revision });
        }}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setFocused(undefined);
        }}
      >
        {sources.slice(0, LIBRARY_LIMITS.browsePage).map((source, index) => (
          <PreviewNode
            key={source.id}
            collectionId={collection.id}
            sourceId={source.id}
            rel=""
            name={source.name}
            directory
            revision={revision}
            showExcluded={excluded}
            active={active}
            level={1}
            initiallyOpen={index === 0}
          />
        ))}
        {rootOverflow > 0 && (
          <li role="presentation">
            <small>{S.more(rootOverflow)}</small>
          </li>
        )}
      </ul>
    </section>
  );
}

function PreviewNode({
  collectionId,
  sourceId,
  rel,
  name,
  directory,
  revision,
  showExcluded,
  active,
  level,
  initiallyOpen,
  reason,
}: {
  collectionId: string;
  sourceId: string;
  rel: string;
  name: string;
  directory: boolean;
  revision: number;
  showExcluded: boolean;
  active: string;
  level: number;
  initiallyOpen?: boolean;
  reason?: PreviewEntry['excluded'];
}) {
  const groupId = useId();
  const key = `${sourceId}/${rel}`;
  const [expanded, expand] = useState(initiallyOpen ?? false);
  const [loaded, setLoaded] = useState<{ revision: number; value: Load }>();
  const expandable = directory && !reason;
  const loading = expanded && expandable;
  const page = loaded?.revision === revision ? loaded.value : undefined;

  useEffect(() => {
    if (!loading || !libraryBridge) return;
    let active = true;
    void libraryBridge.preview(collectionId, sourceId, rel).then(
      (result) => {
        if (active)
          setLoaded({
            revision,
            value: result.ok ? { entries: result.value } : { error: result.error.message },
          });
      },
      (error: unknown) => {
        if (active) setLoaded({ revision, value: { error: libraryError(error) } });
      },
    );
    return () => {
      active = false;
    };
  }, [collectionId, loading, rel, revision, sourceId]);

  const entries =
    page && 'entries' in page
      ? page.entries.filter((entry) => showExcluded || !entry.excluded)
      : [];
  const overflow = entries.length - LIBRARY_LIMITS.browsePage;
  return (
    <li role="presentation">
      <button
        type="button"
        className="settings-links__row library-tree-node"
        data-excluded={!!reason}
        role="treeitem"
        data-tree-key={key}
        tabIndex={active === key ? 0 : -1}
        aria-level={level}
        aria-expanded={expandable ? expanded : undefined}
        aria-owns={loading && entries.length > 0 ? groupId : undefined}
        onClick={expandable ? () => expand(!expanded) : undefined}
      >
        {expandable && (
          <IconChevron
            size={13}
            className={expanded ? 'library-tree-chevron--expanded' : undefined}
          />
        )}
        {reason && <IconWarning size={13} />}
        <bdi>{name}</bdi>
        {reason && <small>{S.reasons[reason]}</small>}
      </button>
      {loading && (
        <>
          {(!page || !entries.length) && (
            <small role="status">
              {!page ? S.previewLoading : 'error' in page ? page.error : S.previewEmpty}
            </small>
          )}
          {entries.length > 0 && (
            <ul id={groupId} role="group" className="library-tree-group">
              {entries.slice(0, LIBRARY_LIMITS.browsePage).map((entry) => (
                <PreviewNode
                  key={entry.rel}
                  collectionId={collectionId}
                  sourceId={sourceId}
                  rel={entry.rel}
                  name={entry.rel.split('/').at(-1) || name}
                  directory={entry.kind === 'folder'}
                  revision={revision}
                  showExcluded={showExcluded}
                  active={active}
                  level={level + 1}
                  reason={entry.excluded}
                />
              ))}
              {overflow > 0 && (
                <li role="presentation">
                  <small>{S.more(overflow)}</small>
                </li>
              )}
            </ul>
          )}
        </>
      )}
    </li>
  );
}
