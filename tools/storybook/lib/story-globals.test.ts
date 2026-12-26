import { describe, expect, it } from 'vitest';
import { coupleThemeDefaults } from '../../../packages/client/appearance/themes';
import { DEFAULT_SETTINGS } from '../../../packages/workspace/settings';
import { DEFAULT_GLOBALS, globalsFromUrl, settingsFor } from './globals';

describe('story globals', () => {
  it('choosing a theme brings its fonts, icons and code surface', () => {
    expect(settingsFor({ ...DEFAULT_GLOBALS, theme: 'liquid-night' })).toEqual({
      ...DEFAULT_SETTINGS,
      ...coupleThemeDefaults(DEFAULT_SETTINGS, { theme: 'liquid-night' }),
    });
  });

  it('an unknown value in the link falls back to the default', () => {
    expect(globalsFromUrl('?globals=theme:nope;density:compact;fontSize:wrong')).toEqual({
      ...DEFAULT_GLOBALS,
      density: 'compact',
    });
  });
});
