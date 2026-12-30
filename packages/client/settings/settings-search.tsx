import { type KeyboardEvent, useCallback, useId, useState } from 'react';
import { IconClose, IconSearch } from '../icons';
import { type SearchEnv, type SearchHit, searchSettings } from './search-index';

export function useSettingsSearch(env: SearchEnv, choose: (hit: SearchHit) => void) {
  const [query, type] = useState('');
  const [active, setActive] = useState(0);
  const id = useId();
  const groups = searchSettings(query, env);
  const hits = groups.flatMap((group) => group.hits);
  const at = Math.min(active, hits.length - 1);
  const setQuery = useCallback((next: string) => {
    type(next);
    setActive(0);
  }, []);
  const pick = (hit: SearchHit) => {
    setQuery('');
    choose(hit);
  };
  const keyDown = (event: KeyboardEvent) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActive(Math.max(0, Math.min(hits.length - 1, at + step)));
    } else if (event.key === 'Enter' && hits[at]) {
      event.preventDefault();
      pick(hits[at]);
    }
  };
  return {
    query,
    /** Anything but blanks: the results stand where the page was. */
    searching: query.trim() !== '',
    setQuery,
    groups,
    hits,
    active: at,
    setActive,
    pick,
    keyDown,
    listId: id,
  };
}

export type SettingsSearch = ReturnType<typeof useSettingsSearch>;

const optionId = (search: SettingsSearch, index: number) => `${search.listId}-${index}`;

export function SettingsSearchField({ search }: { search: SettingsSearch }) {
  const listed = search.hits.length > 0;
  return (
    <div className="settings-search">
      <IconSearch size={14} />
      <input
        type="text"
        role="combobox"
        aria-label="Search settings"
        aria-expanded={listed}
        aria-controls={listed ? search.listId : undefined}
        aria-autocomplete="list"
        aria-activedescendant={listed ? optionId(search, search.active) : undefined}
        placeholder="Search"
        value={search.query}
        onChange={(event) => search.setQuery(event.currentTarget.value)}
        onKeyDown={search.keyDown}
      />
      {search.query && (
        <button
          type="button"
          className="iconbtn settings-search__clear"
          aria-label="Clear"
          title="Clear"
          onClick={() => search.setQuery('')}
        >
          <IconClose size={13} />
        </button>
      )}
    </div>
  );
}

function Marked({ text, query }: { text: string; query: string }) {
  const wanted = query.trim().toLowerCase();
  const at = text.toLowerCase().indexOf(wanted);
  if (at < 0) return text;
  return (
    <>
      {text.slice(0, at)}
      <mark>{text.slice(at, at + wanted.length)}</mark>
      {text.slice(at + wanted.length)}
    </>
  );
}

export function SettingsSearchResults({ search }: { search: SettingsSearch }) {
  if (!search.searching) return null;
  let index = 0;
  return (
    <>
      {search.hits.length > 0 && (
        <div
          id={search.listId}
          role="listbox"
          aria-label="Search results"
          className="settings-results"
        >
          {search.groups.map((group) => (
            // biome-ignore lint/a11y/useSemanticElements: a listbox groups its options by role
            <div
              key={group.heading}
              role="group"
              aria-labelledby={`${search.listId}-${group.hits[0].page}`}
              className="setgroup"
            >
              <div id={`${search.listId}-${group.hits[0].page}`} className="setgroup__title">
                {group.heading}
              </div>
              {group.hits.map((hit) => {
                const own = index++;
                return (
                  <button
                    key={`${hit.page}:${hit.name}`}
                    id={optionId(search, own)}
                    type="button"
                    role="option"
                    tabIndex={-1}
                    aria-selected={own === search.active}
                    className="settings-results__hit"
                    onMouseDown={(event) => event.preventDefault()}
                    onPointerMove={() => search.setActive(own)}
                    onClick={() => search.pick(hit)}
                  >
                    <Marked text={hit.name} query={search.query} />
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      )}
      <p className="settools__hint" role="status">
        {search.hits.length ? '' : 'Nothing matches'}
      </p>
    </>
  );
}
