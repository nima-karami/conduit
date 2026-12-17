import { useRef, useState } from 'react';
import { MENU_VIEWPORT_MARGIN, triggerMenu } from '../../src/menu-position';
import { menuToggleIntent } from '../../src/menu-toggle';
import { IconCheck, IconChevronDown } from '../icons';
import { ContextMenu, type MenuState } from './context-menu';

export interface SelectOption {
  value: string;
  label: string;
  detail?: string;
  group?: string;
}

/**
 * The app's dropdown. A native `<select>` renders its popup with the OS widget: it ignores
 * every theme token, keeps square Windows corners under Neon, and cannot show a check or a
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
}: {
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  ariaLabel?: string;
  disabled?: boolean;
}) {
  const [menu, setMenu] = useState<MenuState | null>(null);
  const openAtMouseDown = useRef(false);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const current = options.find((o) => o.value === value);
  const label = current?.label ?? value;

  const open = () => {
    const el = triggerRef.current;
    if (!el) return;
    setMenu({
      ...triggerMenu(el.getBoundingClientRect()),
      items: options.flatMap((o) => [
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
          wrapLabel: true,
          icon: o.value === value ? <IconCheck size={13} /> : undefined,
          onClick: () => onChange(o.value),
        },
      ]),
    });
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`selectfield${menu ? ' selectfield--open' : ''}`}
        aria-label={ariaLabel}
        title={label}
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
        <span className="selectfield__value">{label}</span>
        <IconChevronDown size={13} className="selectfield__caret" />
      </button>
      {menu && (
        <ContextMenu
          menu={menu}
          onClose={() => setMenu(null)}
          triggerRef={triggerRef}
          minWidth={Math.min(
            Math.max(triggerRef.current?.getBoundingClientRect().width ?? 0, 160),
            Math.max(0, window.innerWidth - 2 * MENU_VIEWPORT_MARGIN),
          )}
        />
      )}
    </>
  );
}
