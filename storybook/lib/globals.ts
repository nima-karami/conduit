import { type AppSettings, DEFAULT_SETTINGS } from '../../src/settings';
import { coupleThemeDefaults } from '../../webview/themes';

export interface StoryGlobals {
  theme: 'aero-dark' | 'aero' | 'neon' | 'all';
  density: AppSettings['density'];
  fontSize: AppSettings['fontSize'];
  background: AppSettings['background'];
  reduceMotion: 'on' | 'off';
}

export const GLOBAL_CHOICES = {
  theme: ['aero-dark', 'aero', 'neon', 'all'],
  density: ['comfortable', 'compact'],
  fontSize: ['small', 'medium', 'large', 'xlarge'],
  background: ['none', 'aurora', 'mesh', 'grid', 'flow', 'shader'],
  reduceMotion: ['on', 'off'],
} as const satisfies { [K in keyof StoryGlobals]: readonly StoryGlobals[K][] };

export const DEFAULT_GLOBALS: StoryGlobals = {
  theme: 'aero-dark',
  density: 'comfortable',
  fontSize: 'medium',
  background: 'aurora',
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
    background:
      GLOBAL_CHOICES.background.find((value) => value === globals.background) ??
      DEFAULT_GLOBALS.background,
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
    theme: g.theme === 'all' ? 'aero-dark' : g.theme,
    density: g.density,
    fontSize: g.fontSize,
    background: g.background,
    reduceMotion: g.reduceMotion === 'on',
  };
}

export function settingsFor(g: StoryGlobals): AppSettings {
  return { ...DEFAULT_SETTINGS, ...coupleThemeDefaults(DEFAULT_SETTINGS, displayPatch(g)) };
}
