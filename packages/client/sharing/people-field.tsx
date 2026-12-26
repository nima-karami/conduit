import { type KeyboardEvent, useId, useMemo, useRef, useState } from 'react';
import { PersonMark } from '../components/person-mark';
import { Popover } from '../components/popover';
import { IconClose } from '../icons';
import { useChips } from '../motion/chips';
import { HIGHLIGHT, useSlidingFill } from '../motion/sliding-fill';
import type { Rect } from '../workbench/menu-position';
import type { Person } from './access';
import { SHARING_STR } from './sharing-strings';

/** Finds people by name or address. `single` keeps one. */
export function PeopleField({
  people,
  picked,
  onChange,
  single = false,
}: {
  people: readonly Person[];
  picked: readonly Person[];
  onChange(picked: readonly Person[]): void;
  single?: boolean;
}) {
  const listId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [text, setText] = useState('');
  const [anchor, setAnchor] = useState<Rect | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useSlidingFill(list, '[aria-selected="true"]', HIGHLIGHT);
  useChips(box, 'input');
  const open = anchor !== null;
  const setOpen = (on: boolean) =>
    setAnchor((at) => (on ? (at ?? box.current?.getBoundingClientRect() ?? null) : null));
  const [at, setAt] = useState(0);
  const words = text.trim().toLocaleLowerCase();
  const found = useMemo(
    () =>
      people
        .filter(({ id }) => !picked.some((person) => person.id === id))
        .filter(({ name, email = '' }) => `${name} ${email}`.toLocaleLowerCase().includes(words))
        // A thousand people can share a network, and the field finds the rest by typing.
        .slice(0, 50),
    [people, picked, words],
  );
  // Seen, the address beside the name tells them apart. A name read aloud has to carry it.
  const nameOf = ({ id, name, email }: Person) =>
    email && people.some((other) => other.id !== id && other.name === name)
      ? `${name}, ${email}`
      : name;
  const active = Math.min(at, found.length - 1);
  const optionId = (index: number) => `${listId}-${index}`;

  function add(person: Person | undefined) {
    if (!person) return;
    onChange(single ? [person] : [...picked, person]);
    setText('');
    setAt(0);
    setOpen(false);
    input.current?.focus();
  }
  const move = (to: number) => {
    setOpen(true);
    setAt(to);
    document.getElementById(optionId(to))?.scrollIntoView({ block: 'nearest' });
  };
  function onKeyDown(e: KeyboardEvent) {
    if (e.key === 'ArrowDown') move(open ? Math.min(active + 1, found.length - 1) : 0);
    else if (e.key === 'ArrowUp') move(Math.max(active - 1, 0));
    else if (e.key === 'Enter' && open) add(found[active]);
    else if (e.key === 'Backspace' && text === '' && picked.length > 0)
      return onChange(picked.slice(0, -1));
    else return;
    e.preventDefault();
  }
  return (
    <div className="people-field">
      <div ref={box} className="people-field__box" onClick={() => input.current?.focus()}>
        {picked.map((person) => (
          <span
            key={person.id}
            data-chip={person.id}
            className="people-field__person"
            title={person.email}
          >
            <PersonMark person={person} decorative />
            <bdi>{person.name}</bdi>
            <button
              type="button"
              className="iconbtn iconbtn--sm"
              aria-label={SHARING_STR.removePerson(nameOf(person))}
              title={SHARING_STR.removePerson(nameOf(person))}
              onClick={() => onChange(picked.filter(({ id }) => id !== person.id))}
            >
              <IconClose size={12} />
            </button>
          </span>
        ))}
        <input
          ref={input}
          autoFocus={picked.length === 0}
          type="text"
          role="combobox"
          aria-label={SHARING_STR.people}
          placeholder={picked.length === 0 ? SHARING_STR.peoplePlaceholder : undefined}
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={open && found.length > 0 ? optionId(active) : undefined}
          autoComplete="off"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setAt(0);
            setOpen(true);
          }}
          onMouseDown={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onKeyDown={onKeyDown}
        />
      </div>
      {anchor && (
        <Popover
          anchor={anchor}
          align="start"
          width={anchor.right - anchor.left}
          triggerRef={box}
          onClose={() => setOpen(false)}
          id={listId}
          className="people-field__list"
          role="listbox"
          aria-label={SHARING_STR.people}
          // The field keeps the focus, or the list would close before the click arrives.
          onMouseDown={(e) => e.preventDefault()}
        >
          <div ref={list} className="ctxmenu__scroll">
            {found.map((person, index) => (
              <div
                key={person.id}
                id={optionId(index)}
                role="option"
                tabIndex={-1}
                className="people-field__option"
                aria-label={nameOf(person)}
                aria-selected={index === active}
                onMouseMove={() => setAt(index)}
                onClick={() => add(person)}
              >
                <PersonMark person={person} decorative />
                <bdi>{person.name}</bdi>
                {/* People with the same name are told apart by it (People §10). */}
                <span className="people-field__email">{person.email}</span>
              </div>
            ))}
            {found.length === 0 && (
              <p className="people-field__none">
                {words ? SHARING_STR.noMatch : SHARING_STR.noPeople}
              </p>
            )}
          </div>
        </Popover>
      )}
    </div>
  );
}
