import { type InputHTMLAttributes, useId, useRef, useState } from 'react';
import { HIGHLIGHT, useSlidingFill } from '../motion/sliding-fill';
import type { Rect } from '../workbench/menu-position';
import { Popover } from './popover';

export interface ComboOption {
  value: string;
  label: string;
}

/**
 * A text field with suggestions: what is typed is the value, listed or not. A `<datalist>` draws
 * its popup with the OS widget, which takes none of the theme (see select-field.tsx).
 */
export function ComboField({
  value,
  options,
  onChange,
  ...input
}: Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'list'> & {
  value: string;
  options: ComboOption[];
  onChange: (value: string) => void;
}) {
  const listId = useId();
  const field = useRef<HTMLInputElement>(null);
  const [anchor, setAnchor] = useState<Rect | null>(null);
  const [at, setAt] = useState(-1);
  const list = useRef<HTMLDivElement>(null);
  useSlidingFill(list, '.ctxmenu__item--active', HIGHLIGHT);
  const words = value.trim().toLocaleLowerCase();
  const found = options
    .filter((o) => `${o.value} ${o.label}`.toLocaleLowerCase().includes(words))
    // The rest are found by typing.
    .slice(0, 50);
  const open = anchor !== null && found.length > 0;
  const active = Math.min(at, found.length - 1);

  const show = () => setAnchor(field.current?.getBoundingClientRect() ?? null);
  const close = () => {
    setAnchor(null);
    setAt(-1);
  };
  const pick = (option: ComboOption) => {
    onChange(option.value);
    close();
  };
  const move = (to: number) => {
    show();
    setAt(to);
    document.getElementById(`${listId}-${to}`)?.scrollIntoView({ block: 'nearest' });
  };

  return (
    <>
      <input
        {...input}
        ref={field}
        role="combobox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open && active >= 0 ? `${listId}-${active}` : undefined}
        aria-autocomplete="list"
        autoComplete="off"
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          setAt(-1);
          show();
        }}
        onClick={show}
        onBlur={close}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') move(open ? Math.min(active + 1, found.length - 1) : 0);
          else if (e.key === 'ArrowUp' && open) move(Math.max(active - 1, 0));
          // With nothing marked, Enter is the form's: the typed text stands.
          else if (e.key === 'Enter' && open && found[active]) pick(found[active]);
          else return;
          e.preventDefault();
        }}
      />
      {open && (
        <Popover
          anchor={anchor}
          // A long name wraps under its field rather than widening the list past it.
          style={{ width: anchor.right - anchor.left }}
          align="start"
          className="ctxmenu"
          triggerRef={field}
          onClose={close}
        >
          <div ref={list} id={listId} role="listbox" className="ctxmenu__scroll">
            {found.map((option, index) => (
              <button
                key={option.value}
                id={`${listId}-${index}`}
                type="button"
                role="option"
                tabIndex={-1}
                aria-selected={index === active}
                className={`ctxmenu__item${index === active ? ' ctxmenu__item--active' : ''}`}
                // The field keeps focus, so picking does not blur it first.
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setAt(index)}
                onClick={() => pick(option)}
              >
                <span className="ctxmenu__label">{option.label}</span>
              </button>
            ))}
          </div>
        </Popover>
      )}
    </>
  );
}
