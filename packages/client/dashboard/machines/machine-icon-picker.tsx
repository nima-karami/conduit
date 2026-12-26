import { type MachineIcon, machineIcon } from '@conduit/protocol/network/machine-facts';
import { type KeyboardEvent, type RefObject, useLayoutEffect, useRef } from 'react';
import { Popover } from '../../components/popover';
import { MACHINE_GLYPHS } from '../../machines/machine-mark';
import type { Rect } from '../../workbench/menu-position';
import { MACHINES_STR } from './machines-strings';

const ICONS = machineIcon.options;
const ACROSS = 5;

/** The ten icons a machine can wear, under the one it wears now. */
export function MachineIconPicker({
  label,
  chosen,
  anchor,
  triggerRef,
  onPick,
  onClose,
}: {
  label: string;
  chosen: MachineIcon;
  anchor: Rect;
  triggerRef: RefObject<HTMLElement | null>;
  onPick: (icon: MachineIcon) => void;
  onClose: () => void;
}) {
  const grid = useRef<HTMLDivElement>(null);
  const current = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => current.current?.focus({ preventScroll: true }), []);
  const onKeyDown = (e: KeyboardEvent) => {
    const all = [...(grid.current?.querySelectorAll('button') ?? [])];
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    const to: Record<string, number> = {
      ArrowRight: at + 1,
      ArrowLeft: at - 1,
      ArrowDown: at + ACROSS,
      ArrowUp: at - ACROSS,
      Home: 0,
      End: all.length - 1,
    };
    if (!Object.hasOwn(to, e.key)) return;
    e.preventDefault();
    all[to[e.key]]?.focus({ preventScroll: true });
  };
  return (
    <Popover
      anchor={anchor}
      align="start"
      onClose={onClose}
      triggerRef={triggerRef}
      className="machine-icons"
    >
      <div
        ref={grid}
        role="menu"
        aria-label={label}
        className="machine-icons__grid"
        onKeyDown={onKeyDown}
      >
        {ICONS.map((icon) => {
          const Glyph = MACHINE_GLYPHS[icon];
          return (
            <button
              key={icon}
              ref={icon === chosen ? current : undefined}
              type="button"
              role="menuitemradio"
              aria-checked={icon === chosen}
              tabIndex={icon === chosen ? 0 : -1}
              title={MACHINES_STR.icons[icon]}
              aria-label={MACHINES_STR.icons[icon]}
              onClick={() => onPick(icon)}
            >
              <Glyph size={18} />
            </button>
          );
        })}
      </div>
    </Popover>
  );
}
