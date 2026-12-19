import { MENU_COMMAND_IDS, type MenuState } from '../src/contracts/mac-shell';

const MAX_COMBO_LENGTH = 64;
const COMBO_IDS = [...MENU_COMMAND_IDS, 'newWindow'] as const;

/** A renderer's report, or null when it is malformed: the menu builder throws on one. */
export function parseMenuState(raw: unknown): MenuState | null {
  if (typeof raw !== 'object' || raw === null || !('combos' in raw) || !('disabled' in raw))
    return null;
  const { combos: given, disabled } = raw;
  if (typeof given !== 'object' || given === null || Array.isArray(given)) return null;
  if (!Array.isArray(disabled)) return null;
  const combos: MenuState['combos'] = {};
  for (const [key, combo] of Object.entries(given)) {
    const id = COMBO_IDS.find((known) => known === key);
    if (id === undefined) return null;
    if (combo === undefined) continue;
    if (typeof combo !== 'string' || combo.length > MAX_COMBO_LENGTH) return null;
    combos[id] = combo;
  }
  return { combos, disabled: MENU_COMMAND_IDS.filter((id) => disabled.includes(id)) };
}

export interface MenuStates {
  report(windowId: number, raw: unknown): void;
  focused(windowId: number): void;
  /** A window lost focus. With none left, as when all are minimised, no window can run a command. */
  blurred(): void;
  /** The renderer is being replaced, so it can't run a command until it reports again. */
  loading(windowId: number): void;
  closed(windowId: number): void;
  has(windowId: number): boolean;
  closeTabCombo(): string;
}

/** What each window last reported for the application menu, and which one the menu shows. */
export function createMenuStates(d: {
  focusedWindow(): number | null;
  apply(state: MenuState | null): void;
  /** Called for the first malformed report only. */
  rejected(windowId: number): void;
}): MenuStates {
  const states = new Map<number, MenuState>();
  let rejected = false;
  return {
    report(windowId, raw) {
      const state = parseMenuState(raw);
      if (!state) {
        if (!rejected) d.rejected(windowId);
        rejected = true;
        return;
      }
      states.set(windowId, state);
      if (d.focusedWindow() === windowId) d.apply(state);
    },
    focused(windowId) {
      d.apply(states.get(windowId) ?? null);
    },
    blurred() {
      if (d.focusedWindow() === null) d.apply(null);
    },
    loading(windowId) {
      states.delete(windowId);
      if (d.focusedWindow() === windowId) d.apply(null);
    },
    closed(windowId) {
      states.delete(windowId);
      if (d.focusedWindow() === null) d.apply(null);
    },
    has: (windowId) => states.has(windowId),
    closeTabCombo() {
      const focused = d.focusedWindow();
      return (focused === null ? undefined : states.get(focused)?.combos.closeTab) ?? '';
    },
  };
}
