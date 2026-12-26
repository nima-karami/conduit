import { type ReactNode, useContext, useId, useRef, useState } from 'react';
import { IconCheck, IconChevronDown } from '../icons';
import { selectMenuMinWidth, triggerMenu } from '../workbench/menu-position';
import { menuToggleIntent } from '../workbench/menu-toggle';
import { ContextMenu, type MenuState } from './context-menu';
import { ControlHint } from './toggle';

export interface SelectOption {
  value: string;
  label: string;
  detail?: string;
  group?: string;
  /** Drawn beside the pick while it is the value. */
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
}: {
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  ariaLabel?: string;
  disabled?: boolean;
  action?: { label: string; disabled?: boolean; run(): void };
  /** For a `<label htmlFor>` beside it. */
  id?: string;
}) {
  const [menu, setMenu] = useState<Omit<MenuState, 'items'> | null>(null);
  const valueId = useId();
  const hint = useContext(ControlHint);
  // The label replaces the button's text, so the pick is announced only from here.
  const described = [ariaLabel && valueId, hint].filter(Boolean).join(' ') || undefined;
  const openAtMouseDown = useRef(false);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const current = options.find((o) => o.value === value);
  const label = current?.label ?? value;

  const open = () => {
    const el = triggerRef.current;
    if (!el) return;
    setMenu({ ...triggerMenu(el.getBoundingClientRect()), opening: {} });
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
        detail: o.detail,
        disabled: o.disabled,
        wrapLabel: true,
        icon: o.value === value ? <IconCheck size={13} /> : undefined,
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
          if (menuToggleIntent(openAtMouseDown.current) === 'close') setMenu(null);
          else open();
        }}
      >
        <span className="selectfield__pick">
          {current?.mark}
          <span id={valueId} className="selectfield__value">
            {label}
          </span>
        </span>
        <IconChevronDown size={13} className="selectfield__caret" />
      </button>
      {menu && (
        <ContextMenu
          menu={{ ...menu, items: items() }}
          onClose={() => setMenu(null)}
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
