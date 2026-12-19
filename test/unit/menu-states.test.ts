import { describe, expect, it, vi } from 'vitest';
import { createMenuStates } from '../../electron/menu-states';
import type { MenuState } from '../../src/contracts/mac-shell';

const state = (closeTab: string): MenuState => ({ combos: { closeTab }, disabled: [] });

function setup(focused: number | null = 1) {
  const now = { focused, left: 2 };
  const apply = vi.fn<(s: MenuState | null) => void>();
  const states = createMenuStates({
    focusedWindow: () => now.focused,
    windowsLeft: () => now.left,
    apply,
  });
  return { now, apply, states };
}

describe('menu states', () => {
  it('shows a report from the focused window only', () => {
    const { apply, states } = setup(1);
    states.report(2, state('Mod+2'));
    expect(apply).not.toHaveBeenCalled();
    states.report(1, state('Mod+1'));
    expect(apply).toHaveBeenCalledExactlyOnceWith(state('Mod+1'));
  });

  it('shows the state of the window that takes focus, and null until it has reported', () => {
    const { apply, states } = setup(null);
    states.report(2, state('Mod+2'));
    states.focused(2);
    states.focused(3);
    expect(apply.mock.calls).toEqual([[state('Mod+2')], [null]]);
  });

  it('shows null only once no window is left', () => {
    const { now, apply, states } = setup(null);
    states.closed(1);
    expect(apply).not.toHaveBeenCalled();
    now.left = 0;
    states.closed(2);
    expect(apply).toHaveBeenCalledExactlyOnceWith(null);
  });

  it('knows which windows have reported, until they reload or close', () => {
    const { states } = setup();
    expect(states.has(1)).toBe(false);
    states.report(1, state('Mod+W'));
    states.report(2, state('Mod+W'));
    expect(states.has(1)).toBe(true);
    states.loading(1);
    states.closed(2);
    expect([states.has(1), states.has(2)]).toEqual([false, false]);
  });

  it("gives the focused window's Close Tab combo, or none", () => {
    const { now, states } = setup(1);
    expect(states.closeTabCombo()).toBe('');
    states.report(1, state('Mod+W'));
    states.report(2, state('Mod+K'));
    expect(states.closeTabCombo()).toBe('Mod+W');
    now.focused = 2;
    expect(states.closeTabCombo()).toBe('Mod+K');
    now.focused = null;
    expect(states.closeTabCombo()).toBe('');
  });
});
