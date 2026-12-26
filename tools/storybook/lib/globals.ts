import { coupleThemeDefaults } from '../../../packages/client/appearance/themes';
import { type AppSettings, DEFAULT_SETTINGS } from '../../../packages/workspace/settings';
import { DEFAULT_THEME, THEMES, type ThemeId } from '../../../packages/workspace/themes/registry';

export interface StoryGlobals {
  theme: ThemeId | 'all';
  density: AppSettings['density'];
  fontSize: AppSettings['fontSize'];
  reduceMotion: 'on' | 'off';
}

export const GLOBAL_CHOICES = {
  theme: [...THEMES.map(({ id }) => id), 'all'],
  density: ['comfortable', 'compact'],
  fontSize: ['small', 'medium', 'large', 'xlarge'],
  reduceMotion: ['on', 'off'],
} as const satisfies { [K in keyof StoryGlobals]: readonly StoryGlobals[K][] };

export const DEFAULT_GLOBALS: StoryGlobals = {
  theme: DEFAULT_THEME,
  density: 'comfortable',
  fontSize: 'medium',
  reduceMotion: 'off',
};

export function parseGlobals(globals: Record<string, unknown>): StoryGlobals {
  return {
    theme: GLOBAL_CHOICES.theme.find((value) => value === globals.theme) ?? DEFAULT_GLOBALS.theme,
    density:
      GLOBAL_CHOICES.density.find((value) => value === globals.density) ?? DEFAULT_GLOBALS.density,
    fontSize:
      GLOBAL_CHOICES.fontSize.find((value) => value === globals.fontSize) ??
      DEFAULT_GLOBALS.fontSize,
    reduceMotion:
      GLOBAL_CHOICES.reduceMotion.find((value) => value === globals.reduceMotion) ??
      DEFAULT_GLOBALS.reduceMotion,
  };
}

export function globalsFromUrl(search: string): StoryGlobals {
  const globals = new URLSearchParams(search).get('globals') ?? '';
  const entries = globals.split(';').map((pair) => pair.split(':'));
  return parseGlobals(Object.fromEntries(entries.filter((entry) => entry.length === 2)));
}

export function displayPatch(g: StoryGlobals): Partial<AppSettings> {
  return {
    theme: g.theme === 'all' ? DEFAULT_THEME : g.theme,
    density: g.density,
    fontSize: g.fontSize,
    reduceMotion: g.reduceMotion === 'on',
  };
}

export function settingsFor(g: StoryGlobals): AppSettings {
  return { ...DEFAULT_SETTINGS, ...coupleThemeDefaults(DEFAULT_SETTINGS, displayPatch(g)) };
}
