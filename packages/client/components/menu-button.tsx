import { type MouseEvent, type ReactNode, useRef, useState } from 'react';
import { BAR_MENU_WIDTH, barMenuSurface, hangFromBar } from '../shell/bar-menu';
import { type PopoverAlign, type PopoverSide, triggerMenu } from '../workbench/menu-position';
import { menuToggleIntent } from '../workbench/menu-toggle';
import { ContextMenu, type MenuEntry, type MenuState } from './context-menu';
import { pressedAfresh } from './pressed-afresh';

/**
 * A button with a menu under itself: a second press closes it. With `inBar`, the menu's id among
 * the surfaces, the menu is part of the app bar when the button is in it.
 */
export function useMenuButton(
  items: () => readonly MenuEntry[],
  inBar?: string,
  /** The entries are told again while the menu is open, as ticks in it change. */
  live = false,
) {
  const [menu, setMenu] = useState<(MenuState & { hung: boolean }) | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  const close = () => setMenu(null);
  return {
    trigger,
    pressed: {
      ref: trigger,
      'aria-haspopup': 'menu' as const,
      'aria-expanded': menu !== null,
      onMouseDown: (e: MouseEvent<HTMLButtonElement>) => {
        pressedAfresh(e.currentTarget);
        wasOpen.current = menu !== null;
      },
      onClick: (e: MouseEvent<HTMLButtonElement>) => {
        const keyboard = e.detail === 0;
        if (menuToggleIntent(keyboard ? menu !== null : wasOpen.current) === 'close')
          return close();
        const place = inBar ? hangFromBar(e.currentTarget) : null;
        setMenu({
          ...(place ?? triggerMenu(e.currentTarget.getBoundingClientRect())),
          hung: place !== null,
          keyboard,
          items: [...items()],
        });
      },
    },
    menu: menu && (
      <ContextMenu
        menu={live ? { ...menu, items: [...items()], opening: menu } : menu}
        onClose={close}
        triggerRef={trigger}
        {...(inBar &&
          menu.hung && {
            hung: barMenuSurface(inBar, () => trigger.current),
            minWidth: BAR_MENU_WIDTH,
            maxWidth: BAR_MENU_WIDTH,
          })}
      />
    ),
  };
}

/** For a menu kept away from the button that opens it: what makes the two one shape. */
export function hangOn(button: Element, side?: PopoverSide, align?: PopoverAlign) {
  const place = triggerMenu(button.getBoundingClientRect(), side, align);
  return { ...place, trigger: { current: button } };
}

/** The press that opened the menu, made again: it closes it. */
export const isSecondPress = (
  open: MenuState | null | undefined,
  next: Pick<MenuState, 'trigger'>,
) => !!next.trigger && open?.trigger?.current === next.trigger.current;

/** An icon that opens a menu under itself. */
export function MenuButton({
  label,
  icon,
  items,
  className = 'iconbtn',
}: {
  label: string;
  icon: ReactNode;
  items: readonly MenuEntry[];
  className?: string;
}) {
  const { pressed, menu } = useMenuButton(() => items);
  return (
    <>
      <button {...pressed} type="button" className={className} title={label} aria-label={label}>
        {icon}
      </button>
      {menu}
    </>
  );
}
