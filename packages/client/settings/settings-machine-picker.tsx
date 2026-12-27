import { type KeyboardEvent, useEffect, useId, useRef, useState } from 'react';
import { isBrowserShell } from '../bridge';
import { Popover } from '../components/popover';
import { IconCheck, IconChevronDown } from '../icons';
import { HIGHLIGHT, useSlidingFill } from '../motion/sliding-fill';
import type { Rect } from '../workbench/menu-position';
import type { MachineRef } from './settings-target';

export function SettingsMachinePicker({
  machines,
  value,
  onChange,
}: {
  machines: readonly MachineRef[];
  value: string | null;
  onChange(machineId: string | null): void;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const [anchor, openAt] = useState<Rect | null>(null);
  const [highlight, setHighlight] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  useSlidingFill(list, '.ctxmenu__item--active', HIGHLIGHT);
  const typed = useRef({ text: '', at: 0 });
  const options = [
    { id: null, name: isBrowserShell() ? 'This browser' : 'This computer', state: '' },
    ...machines.map((machine) => ({
      id: machine.machineId,
      name: machine.name,
      state:
        machine.state === 'up' ? '' : machine.state === 'revoked' ? 'Not available' : 'Offline',
    })),
  ];
  const selected = Math.max(
    0,
    options.findIndex((option) => option.id === value),
  );
  const active = Math.min(highlight, options.length - 1);
  const optionId = (index: number) => `${id}-option-${index}`;

  useEffect(() => {
    if (anchor)
      document.getElementById(`${id}-option-${active}`)?.scrollIntoView?.({ block: 'nearest' });
  }, [active, anchor, id]);

  function close() {
    openAt(null);
    typed.current = { text: '', at: 0 };
  }

  function open(index: number) {
    const rect = trigger.current?.getBoundingClientRect();
    if (!rect) return;
    setHighlight(index);
    openAt(rect);
  }

  function pick(index: number) {
    const option = options[index];
    if (option) onChange(option.id);
    close();
  }

  function keyboard(event: KeyboardEvent<HTMLButtonElement>) {
    const { key } = event;
    const index = anchor ? active : selected;
    if (key === 'Tab') {
      close();
      return;
    }
    if (key === 'Escape') {
      if (anchor) {
        event.preventDefault();
        event.stopPropagation();
        close();
      }
      return;
    }
    if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Home' || key === 'End') {
      event.preventDefault();
      const last = options.length - 1;
      const next =
        key === 'Home'
          ? 0
          : key === 'End'
            ? last
            : Math.min(last, Math.max(0, index + (key === 'ArrowDown' ? 1 : -1)));
      if (anchor) setHighlight(next);
      else open(next);
      return;
    }
    if (key === 'Enter' || key === ' ') {
      event.preventDefault();
      if (anchor) pick(active);
      else open(selected);
      return;
    }
    if (key.length !== 1 || event.metaKey || event.ctrlKey || event.altKey) return;
    const now = Date.now();
    const letter = key.toLocaleLowerCase();
    const previous = now - typed.current.at > 600 ? '' : typed.current.text;
    const prefix = previous === letter ? letter : previous + letter;
    typed.current = { text: prefix, at: now };
    const matches = options.findIndex((_, offset) => {
      const candidate = prefix.length === 1 ? (index + offset + 1) % options.length : offset;
      return options[candidate].name.toLocaleLowerCase().startsWith(prefix);
    });
    if (matches < 0) return;
    event.preventDefault();
    const next = prefix.length === 1 ? (index + matches + 1) % options.length : matches;
    if (anchor) setHighlight(next);
    else open(next);
  }

  if (value === null && !machines.length) return null;
  const label = options[selected].name;
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className={`selectfield settings-machine-picker${anchor ? ' selectfield--open' : ''}`}
        role="combobox"
        aria-label="Settings machine"
        aria-haspopup="listbox"
        aria-expanded={anchor !== null}
        aria-controls={anchor ? id : undefined}
        aria-activedescendant={anchor ? optionId(active) : undefined}
        title={label}
        onClick={() => (anchor ? close() : open(selected))}
        onKeyDown={keyboard}
      >
        <span className="selectfield__value">{label}</span>
        <IconChevronDown size={13} className="selectfield__caret" />
      </button>
      <span className="sr-only" aria-live="polite">
        Settings for {label}
      </span>
      {anchor && (
        <Popover
          anchor={anchor}
          align="start"
          width={Math.max(anchor.right - anchor.left, 160)}
          triggerRef={trigger}
          onClose={close}
          className="ctxmenu settings-machine-options"
          id={id}
          role="listbox"
          aria-label="Settings machine"
        >
          <div ref={list} className="ctxmenu__scroll">
            {options.map((option, index) => (
              <button
                key={option.id ?? ''}
                id={optionId(index)}
                title={option.name}
                type="button"
                role="option"
                tabIndex={-1}
                aria-selected={index === selected}
                className={`ctxmenu__item${index === active ? ' ctxmenu__item--active' : ''}`}
                onMouseDown={(event) => event.preventDefault()}
                onPointerMove={() => setHighlight(index)}
                onClick={() => pick(index)}
              >
                <span className="ctxmenu__label">{option.name}</span>
                {option.state && <span className="ctxmenu__detail">{option.state}</span>}
                {index === selected && <IconCheck size={14} className="ctxmenu__check" />}
              </button>
            ))}
          </div>
        </Popover>
      )}
    </>
  );
}
