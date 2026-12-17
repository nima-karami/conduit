import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../../src/settings';
import { DEFAULT_GLOBALS, globalsFromUrl, settingsFor } from '../../storybook/lib/globals';
import { coupleThemeDefaults } from '../../webview/themes';

describe('story globals', () => {
  it('choosing Neon brings its fonts, icons and code surface', () => {
    expect(settingsFor({ ...DEFAULT_GLOBALS, theme: 'neon' })).toEqual({
      ...DEFAULT_SETTINGS,
      ...coupleThemeDefaults(DEFAULT_SETTINGS, { theme: 'neon' }),
    });
  });

  it('an unknown value in the link falls back to the default', () => {
    expect(
      globalsFromUrl('?globals=theme:nope;density:compact;fontSize:wrong;background:grid'),
    ).toEqual({
      ...DEFAULT_GLOBALS,
      density: 'compact',
      background: 'grid',
    });
  });
});
