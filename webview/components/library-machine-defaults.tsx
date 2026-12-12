import { useId, useState } from 'react';
import type { LibraryCollection, LibraryConfig } from '../../src/contracts/library';
import { LIBRARY_STR as S } from '../library-strings';

interface Machine {
  id: string;
  name: string;
  guest: boolean;
}

type Change = (ids: string[]) => string[];

export function LibraryMachineDefaults({
  machines,
  collections,
  config,
  ceilings,
  disabled,
  onChange,
}: {
  machines: Machine[];
  collections: LibraryCollection[];
  config: LibraryConfig;
  ceilings?: Record<string, number>;
  disabled: boolean;
  onChange: (machine: string, change: Change) => void;
}) {
  return (
    <section className="settings-links__detail" aria-label={S.defaults}>
      <h3>{S.defaults}</h3>
      {machines.map((machine) => (
        <div
          className="set library-machine"
          key={machine.id}
          aria-disabled={machine.guest || undefined}
        >
          <div className="set__label">
            <span className="set__title">{machine.name}</span>
            <span className="set__desc">
              {machine.guest ? S.guest : S.ceiling(ceilings?.[machine.id] ?? 0)}
            </span>
          </div>
          {!machine.guest && (
            <CollectionChips
              machine={machine.name}
              collections={collections}
              selected={config.machineDefaults[machine.id] ?? []}
              disabled={disabled}
              onChange={(change) => onChange(machine.id, change)}
            />
          )}
        </div>
      ))}
    </section>
  );
}

function CollectionChips({
  machine,
  collections,
  selected,
  disabled,
  onChange,
}: {
  machine: string;
  collections: LibraryCollection[];
  selected: string[];
  disabled: boolean;
  onChange: (change: Change) => void;
}) {
  const id = useId();
  const [expanded, expand] = useState(false);
  const [filter, setFilter] = useState('');
  const [highlight, setHighlight] = useState(0);
  const active = collections.filter((collection) => selected.includes(collection.id));
  const choices = collections.filter(
    (collection) =>
      !selected.includes(collection.id) &&
      collection.name.toLocaleLowerCase().includes(filter.toLocaleLowerCase()),
  );
  const option = choices[Math.min(highlight, choices.length - 1)];
  const optionId = (collection: LibraryCollection) => `${id}-${collection.id}`;
  const add = (collection: LibraryCollection) => {
    if (disabled) return;
    onChange((ids) => (ids.includes(collection.id) ? ids : [...ids, collection.id]));
    setFilter('');
    expand(false);
  };
  const remove = (collection: LibraryCollection) =>
    onChange((ids) => ids.filter((value) => value !== collection.id));

  return (
    <div className="library-machine-choices">
      <div className="ns-chiprow">
        {active.map((collection) => (
          <span className="ns-chip" key={collection.id}>
            <span className="library-chip-label">{collection.name}</span>
            <button
              className="iconbtn ns-chip__remove"
              type="button"
              disabled={disabled}
              aria-label={S.removeCollection(collection.name)}
              onClick={() => remove(collection)}
            >
              ×
            </button>
          </span>
        ))}
        <input
          type="text"
          className="modal__input"
          role="combobox"
          aria-label={S.addCollection(machine)}
          placeholder={S.addCollectionPlaceholder}
          aria-autocomplete="list"
          aria-expanded={expanded}
          aria-controls={expanded ? id : undefined}
          aria-activedescendant={expanded && option ? optionId(option) : undefined}
          value={filter}
          readOnly={disabled}
          onFocus={() => expand(true)}
          onClick={() => expand(true)}
          onBlur={() => expand(false)}
          onChange={(event) => {
            setFilter(event.target.value);
            setHighlight(0);
            expand(true);
          }}
          onKeyDown={(event) => {
            if (disabled) return;
            if (event.key === 'Escape' && expanded) {
              event.stopPropagation();
              expand(false);
            } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              const step = event.key === 'ArrowDown' ? 1 : -1;
              setHighlight(
                expanded ? Math.max(0, Math.min(choices.length - 1, highlight + step)) : 0,
              );
              expand(true);
            } else if (event.key === 'Enter') {
              event.preventDefault();
              if (expanded && option) add(option);
              else expand(true);
            } else if (event.key === 'Backspace' && !filter && active.length) {
              event.preventDefault();
              remove(active[active.length - 1]);
            }
          }}
        />
      </div>
      {expanded && (
        <>
          {!choices.length && <small>{S.noMatches}</small>}
          <ul id={id} role="listbox" aria-label={S.collections}>
            {choices.map((choice, index) => (
              <li
                key={choice.id}
                role="option"
                id={optionId(choice)}
                aria-selected={choice === option}
                className={`projpicker__row${choice === option ? ' projpicker__row--active' : ''}`}
                onMouseDown={(event) => event.preventDefault()}
                onMouseEnter={() => setHighlight(index)}
                onClick={() => add(choice)}
              >
                <bdi>{choice.name}</bdi>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
