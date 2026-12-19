import type { MenuState } from '../src/contracts/mac-shell';

export interface MenuStates {
  report(windowId: number, state: MenuState): void;
  focused(windowId: number): void;
  /** The renderer is being replaced, so it can't run a command until it reports again. */
  loading(windowId: number): void;
  closed(windowId: number): void;
  has(windowId: number): boolean;
  closeTabCombo(): string;
}

/** What each window last reported for the application menu, and which one the menu shows. */
export function createMenuStates(d: {
  focusedWindow(): number | null;
  windowsLeft(): number;
  apply(state: MenuState | null): void;
}): MenuStates {
  const states = new Map<number, MenuState>();
  return {
    report(windowId, state) {
      states.set(windowId, state);
      if (d.focusedWindow() === windowId) d.apply(state);
    },
    focused(windowId) {
      d.apply(states.get(windowId) ?? null);
    },
    loading(windowId) {
      states.delete(windowId);
    },
    closed(windowId) {
      states.delete(windowId);
      if (d.windowsLeft() === 0) d.apply(null);
    },
    has: (windowId) => states.has(windowId),
    closeTabCombo() {
      const focused = d.focusedWindow();
      return (focused === null ? undefined : states.get(focused)?.combos.closeTab) ?? '';
    },
  };
}
