import { type ReactNode, useContext, useId, useRef, useState } from 'react';
import { IconChevronDown } from '../icons';
import { selectMenuMinWidth, triggerMenu } from '../workbench/menu-position';
import { menuToggleIntent } from '../workbench/menu-toggle';
import { ContextMenu, type MenuState } from './context-menu';
import { ControlHint } from './toggle';
import { useValueFade } from './value-fade';

export interface SelectOption {
  value: string;
  label: string;
  detail?: ReactNode;
  /** A detail that the field shows as well while this is the value. */
  note?: string | undefined;
  group?: string;
  separatorBefore?: boolean;
  /** Leads its row, and the field while it is the value. */
  mark?: ReactNode;
  /** Listed but not to be picked; `detail` says why. */
  disabled?: boolean;
}

/**
 * The app's dropdown. A native `<select>` renders its popup with the OS widget: it ignores
 * every theme token, keeps its own corners, and cannot show a check or a
 * chevron of ours — so a settings pane full of them read as borrowed chrome.
 *
 * Built on the same floating menu the branch switcher and commit picker use, so it inherits
 * viewport clamping, keyboard nav, Escape, outside-click and the portal that escapes our
 * blurred panels — rather than being a second menu implementation.
 *
 * `menuToggleIntent` + `triggerRef` give the trigger the toggle contract: clicking an open
 * menu's own trigger closes it instead of dismiss-then-reopen.
 */
export function SelectField({
  value,
  options,
  onChange,
  ariaLabel,
  disabled,
  action,
  id,
  onOpenChange,
}: {
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  ariaLabel?: string;
  disabled?: boolean;
  action?: { label: string; disabled?: boolean; run(): void };
  /** For a `<label htmlFor>` beside it. */
  id?: string;
  /** For a caller whose options must not move while the menu is open. */
  onOpenChange?: (open: boolean) => void;
}) {
  const [menu, setMenu] = useState<Omit<MenuState, 'items'> | null>(null);
  const valueId = useId();
  const hint = useContext(ControlHint);
  // The label replaces the button's text, so the pick is announced only from here.
  const described = [ariaLabel && valueId, hint].filter(Boolean).join(' ') || undefined;
  const openAtMouseDown = useRef(false);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const pick = useValueFade<HTMLSpanElement>(value);

  const current = options.find((o) => o.value === value);
  const label = current?.label ?? value;

  const show = (next: Omit<MenuState, 'items'> | null) => {
    setMenu(next);
    onOpenChange?.(next !== null);
  };
  const open = () => {
    const el = triggerRef.current;
    if (!el) return;
    show({ ...triggerMenu(el.getBoundingClientRect()), opening: {} });
  };
  // Read while it is open: a machine that comes back must not stay disabled in it.
  const items = (): MenuState['items'] => [
    ...options.flatMap((o) => [
      ...(o.group
        ? [
            {
              label: o.group,
              key: `group:${o.value}`,
              separatorBefore: true,
              disabled: true,
              onClick: () => {},
            },
          ]
        : []),
      {
        key: o.value,
        label: o.label,
        detail: o.detail ?? o.note,
        separatorBefore: o.separatorBefore,
        disabled: o.disabled,
        wrapLabel: true,
        icon: o.mark,
        current: o.value === value,
        onClick: () => onChange(o.value),
      },
    ]),
    ...(action
      ? [
          {
            label: action.label,
            disabled: action.disabled,
            separatorBefore: options.length > 0,
            onClick: action.run,
          },
        ]
      : []),
  ];

  return (
    <>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        className={`selectfield${menu ? ' selectfield--open' : ''}`}
        aria-label={ariaLabel}
        aria-describedby={described}
        aria-haspopup="listbox"
        aria-expanded={menu !== null}
        disabled={disabled}
        onMouseDown={() => {
          openAtMouseDown.current = menu !== null;
        }}
        onClick={() => {
          if (menuToggleIntent(openAtMouseDown.current) === 'close') show(null);
          else open();
        }}
      >
        <span ref={pick} className="selectfield__pick">
          {current?.mark}
          <span id={valueId} className="selectfield__value">
            {label}
            {current?.note && <span className="selectfield__note"> {current.note}</span>}
          </span>
        </span>
        <IconChevronDown size={13} className="selectfield__caret" />
      </button>
      {menu && (
        <ContextMenu
          menu={{ ...menu, items: items() }}
          onClose={() => show(null)}
          triggerRef={triggerRef}
          minWidth={selectMenuMinWidth(
            triggerRef.current?.getBoundingClientRect().width ?? 0,
            window.innerWidth,
          )}
        />
      )}
    </>
  );
}
