import { describe, expect, it } from 'vitest';
import { MENU_COMMAND_IDS } from '../../src/contracts/mac-shell';
import { DEFAULT_SETTINGS } from '../../src/settings';
import { SHORTCUT_ACTIONS } from '../../webview/shortcuts';

describe('mac-shell contract', () => {
  it('names only commands the renderer registers', () => {
    const known = new Set(SHORTCUT_ACTIONS.map((a) => a.id));
    expect(MENU_COMMAND_IDS.filter((id) => !known.has(id))).toEqual([]);
  });

  it('shows the menu bar icon unless the user turns it off', () => {
    expect(DEFAULT_SETTINGS.menuBarIcon).toBe(true);
  });
});
