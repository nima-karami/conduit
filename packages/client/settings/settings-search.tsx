import { type KeyboardEvent, useCallback, useId, useRef, useState } from 'react';
import { IconClose, IconSearch } from '../icons';
import { SettingLabel } from './rows';
import { type SearchEnv, type SearchHit, type SettingsRows, searchSettings } from './search-index';
import { MachineIdentityContext, useMachineIdentity } from './sections/machine';
import { SettingControl } from './setting-groups';
import { useSettingsTarget } from './settings-target';

export function useSettingsSearch(
  env: SearchEnv,
  choose: (hit: SearchHit) => void,
  registered?: SettingsRows,
) {
  const [query, type] = useState('');
  const [active, setActive] = useState(0);
  const id = useId();
  const groups = searchSettings(query, env, registered);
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
  const field = useRef<HTMLInputElement>(null);
  return (
    <div className="settings-search">
      <IconSearch size={14} />
      <input
        ref={field}
        type="text"
        role="combobox"
        aria-label="Search settings"
        aria-expanded={listed}
        aria-controls={listed ? search.listId : undefined}
        aria-autocomplete="list"
        aria-haspopup="grid"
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
          onClick={() => {
            search.setQuery('');
            field.current?.focus();
          }}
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

export function SettingsSearchResults({
  search,
  serverConnected = true,
}: {
  search: SettingsSearch;
  serverConnected?: boolean;
}) {
  if (search.hits.some((hit) => hit.page === 'machine' && hit.control)) {
    return <MachineSearchResults search={search} serverConnected={serverConnected} />;
  }
  return <SearchResults search={search} />;
}

function MachineSearchResults({
  search,
  serverConnected,
}: {
  search: SettingsSearch;
  serverConnected: boolean;
}) {
  const { machine, state } = useSettingsTarget();
  const identity = useMachineIdentity(machine ? state.kind === 'ready' : serverConnected);
  return (
    <MachineIdentityContext value={identity}>
      <SearchResults search={search} />
      {identity.feedback}
      {identity.dialog}
    </MachineIdentityContext>
  );
}

function SearchResults({ search }: { search: SettingsSearch }) {
  if (!search.searching) return null;
  let index = 0;
  return (
    <>
      {search.hits.length > 0 && (
        <div
          id={search.listId}
          role="grid"
          aria-label="Search results"
          className="settings-results"
        >
          {search.groups.map((group) => (
            <div
              key={group.hits[0].page}
              role="rowgroup"
              aria-labelledby={`${search.listId}-${group.hits[0].page}`}
              className="setgroup"
            >
              <div id={`${search.listId}-${group.hits[0].page}`} className="setgroup__title">
                {group.heading}
              </div>
              {group.hits.map((hit) => {
                const own = index++;
                return (
                  <div
                    key={`${hit.name}-${own}`}
                    id={optionId(search, own)}
                    role="row"
                    aria-selected={own === search.active}
                    className="settings-results__row"
                    onPointerMove={() => search.setActive(own)}
                  >
                    <div role="gridcell">
                      {hit.control ? (
                        <div className="settings-results__live">
                          <SettingLabel.Provider
                            value={(title) => <Marked text={title} query={search.query} />}
                          >
                            <SettingControl row={hit.control} />
                          </SettingLabel.Provider>
                          <button
                            type="button"
                            className="iconbtn settings-results__open"
                            aria-label={`Open ${hit.name} in ${group.heading}`}
                            title={`Open ${group.heading}`}
                            onClick={() => search.pick(hit)}
                          >
                            <IconSearch size={13} />
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          className="settings-results__hit"
                          onClick={() => search.pick(hit)}
                        >
                          <Marked text={hit.name} query={search.query} />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      )}
      {!search.hits.length && (
        <p className="settools__hint" role="status">
          No settings found
        </p>
      )}
    </>
  );
}
