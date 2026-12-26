import { describe, expect, it, vi } from 'vitest';
import {
  MENU_COMMAND_IDS,
  type MenuState,
} from '../../../../packages/workspace/contracts/mac-shell';
import { createMenuStates, parseMenuState } from './menu-states';

const state = (closeTab: string): MenuState => ({ combos: { closeTab }, disabled: [] });

function setup(focused: number | null = 1) {
  const now = { focused };
  const rejected = vi.fn();
  const apply = vi.fn<(s: MenuState | null) => void>();
  const applyFullScreen = vi.fn<(on: boolean) => void>();
  const states = createMenuStates({
    focusedWindow: () => now.focused,
    apply,
    applyFullScreen,
    rejected,
  });
  return { now, apply, applyFullScreen, rejected, states };
}

describe('full screen', () => {
  it('follows the focused window entering and leaving', () => {
    const { applyFullScreen, states } = setup(1);
    states.fullScreen(1, true);
    states.fullScreen(2, true);
    states.fullScreen(2, false);
    states.fullScreen(1, false);
    expect(applyFullScreen.mock.calls).toEqual([[true], [false]]);
  });

  it('follows focus between windows that differ', () => {
    const { now, applyFullScreen, states } = setup(1);
    states.fullScreen(2, true);
    const last = (focused: number | null) => {
      now.focused = focused;
      if (focused === null) states.blurred();
      else states.focused(focused);
      return applyFullScreen.mock.lastCall?.[0];
    };
    expect(last(2)).toBe(true);
    expect(last(1)).toBe(false);
    expect(last(2)).toBe(true);
    expect(last(null)).toBe(false);
  });

  it('survives a reload and is forgotten with the window', () => {
    const { now, applyFullScreen, states } = setup(1);
    states.fullScreen(1, true);
    states.loading(1);
    expect(applyFullScreen).toHaveBeenLastCalledWith(true);
    now.focused = null;
    states.closed(1);
    expect(applyFullScreen).toHaveBeenLastCalledWith(false);
    now.focused = 1;
    states.focused(1);
    expect(applyFullScreen).toHaveBeenLastCalledWith(false);
  });
});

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

  it('shows null once no window has focus, and the state again when one does', () => {
    const { now, apply, states } = setup(1);
    states.report(1, state('Mod+1'));
    apply.mockClear();
    now.focused = 2;
    states.blurred();
    expect(apply).not.toHaveBeenCalled();
    now.focused = null;
    states.blurred();
    now.focused = 1;
    states.focused(1);
    expect(apply.mock.calls).toEqual([[null], [state('Mod+1')]]);
  });

  it('shows null when the focused window reloads, not when another does', () => {
    const { apply, states } = setup(1);
    states.loading(2);
    expect(apply).not.toHaveBeenCalled();
    states.loading(1);
    expect(apply).toHaveBeenCalledExactlyOnceWith(null);
  });

  it('shows null when a window closes and leaves none focused', () => {
    const { now, apply, states } = setup(1);
    states.closed(2);
    expect(apply).not.toHaveBeenCalled();
    now.focused = null;
    states.closed(1);
    expect(apply).toHaveBeenCalledExactlyOnceWith(null);
  });

  it('keeps the last good report when a malformed one arrives, and says so once', () => {
    const { apply, rejected, states } = setup(1);
    states.report(1, state('Mod+W'));
    states.report(1, { combos: null, disabled: [] });
    states.report(1, undefined);
    states.focused(1);
    expect(apply.mock.calls).toEqual([[state('Mod+W')], [state('Mod+W')]]);
    expect(rejected).toHaveBeenCalledOnce();
    states.report(2, { combos: {}, disabled: null });
    expect(states.has(2)).toBe(false);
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

describe('parseMenuState', () => {
  it('keeps known commands and drops unknown disabled ones', () => {
    expect(
      parseMenuState({
        combos: { save: 'Mod+S', newWindow: '', closeTab: undefined },
        disabled: ['undo', 'nope', 7, 'undo'],
        extra: 1,
      }),
    ).toEqual({ combos: { save: 'Mod+S', newWindow: '' }, disabled: ['undo'] });
  });

  it('accepts a report that names every command', () => {
    const full: MenuState = {
      combos: Object.fromEntries(MENU_COMMAND_IDS.map((id) => [id, 'Mod+K'])),
      disabled: [...MENU_COMMAND_IDS],
    };
    expect(parseMenuState(full)).toEqual(full);
  });

  it.each([
    ['no state', undefined],
    ['null', null],
    ['a string', 'state'],
    ['null combos', { combos: null, disabled: [] }],
    ['a list for combos', { combos: [], disabled: [] }],
    ['a combo that is no string', { combos: { save: 5 }, disabled: [] }],
    ['an endless combo', { combos: { save: 'M'.repeat(65) }, disabled: [] }],
    ['an unknown command', { combos: { format: 'Mod+F' }, disabled: [] }],
    ['an inherited name', { combos: JSON.parse('{"__proto__":"Mod+F"}'), disabled: [] }],
    ['null disabled', { combos: {}, disabled: null }],
    ['disabled that is no list', { combos: {}, disabled: 'undo' }],
  ])('rejects %s', (_name, raw) => {
    expect(parseMenuState(raw)).toBeNull();
  });
});
