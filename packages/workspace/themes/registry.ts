// Every theme, stated once (ADR 0010). Data only, and importable by plain Node: Desktop's main
// process reads it before there is a page, and the build and test scripts read it directly.

export type ThemeId = 'liquid-night';
/** Themes of one family share their shape and their options: the modes of one look. */
export type ThemeFamily = 'liquid';

/** Explorer file-icon style: no icons, monochrome line icons, or per-type coloured icons. */
export type IconPack = 'none' | 'minimal' | 'colored';

/** Reusable treatments, each a `data-*` attribute on <html> written once in the client. */
export interface ThemeTraits {
  /** `scene`: a drawn background behind the panels (packages/client/themes/scene.ts). */
  ground: 'plain' | 'scene';
}

export interface ThemeChoice {
  id: string;
  label: string;
  /** The colour it stands for; a choice without one is shown by its picture. */
  swatch?: string;
  /** Picks that only this choice offers. */
  options?: readonly ThemeOption[];
}

export interface ThemeOption {
  id: string;
  label: string;
  default: string;
  choices: readonly ThemeChoice[];
}

export interface ThemeDefinition {
  id: ThemeId;
  family: ThemeFamily;
  label: string;
  scheme: 'light' | 'dark';
  /** Opaque, painted by the window before any stylesheet exists. */
  ground: string;
  /** The stylesheet's --win-pad, for the window controls Desktop places over the page. */
  windowPad: number;
  // The four below are applied on a theme switch unless the user has pinned that axis.
  fontUi: string;
  fontMono: string;
  iconPack: IconPack;
  surfaceColor: string;
  traits: ThemeTraits;
  options: readonly ThemeOption[];
}

const hue = (id: string, label: string, swatch: string) => ({ id, label, swatch });

/** A drawn background and its colours, the first being its default. Its scene, by the same ids, is in
    packages/client/themes/liquid-night/backgrounds.ts. */
const background = (id: string, label: string, ...colours: ThemeChoice[]): ThemeChoice => ({
  id,
  label,
  options: [{ id: 'colour', label: 'Colour', default: colours[0].id, choices: colours }],
});

export const THEMES: readonly ThemeDefinition[] = [
  {
    id: 'liquid-night',
    family: 'liquid',
    label: 'Liquid Night',
    scheme: 'dark',
    ground: '#060409',
    windowPad: 12,
    fontUi: 'inter',
    fontMono: 'plexmono',
    iconPack: 'colored',
    surfaceColor: '#060608',
    traits: { ground: 'scene' },
    options: [
      {
        id: 'background',
        label: 'Background',
        default: 'liquid-night',
        choices: [
          background(
            'liquid-night',
            'Liquid Night',
            hue('magenta', 'Magenta', '#ff4f90'),
            hue('violet', 'Violet', '#9a7bff'),
            hue('ember', 'Ember', '#ff8446'),
            hue('lagoon', 'Lagoon', '#4fd8c5'),
          ),
          background(
            'mist',
            'Mist on the ridges',
            hue('dusk', 'Dusk', '#c58ab4'),
            hue('blue-hour', 'Blue hour', '#7f9fe0'),
            hue('first-light', 'First light', '#f09a62'),
            hue('pine', 'Pine', '#7cc3a4'),
          ),
          background(
            'dunes',
            'Night dunes',
            hue('rust', 'Rust', '#e07a4c'),
            hue('moon', 'Moon', '#9fb0d0'),
            hue('rose', 'Rose', '#e8739a'),
          ),
          background(
            'star-trails',
            'Star trails',
            hue('indigo', 'Indigo', '#8f9cff'),
            hue('ember', 'Ember', '#ff9a66'),
            hue('teal', 'Teal', '#6fd0cc'),
          ),
          background(
            'paper',
            'Paper lantern',
            hue('coral', 'Coral', '#ff7d6a'),
            hue('blue', 'Blue', '#7aa2ff'),
            hue('moss', 'Moss', '#a5c878'),
            hue('plum', 'Plum', '#c78cff'),
          ),
        ],
      },
    ],
  },
];

export const DEFAULT_THEME: ThemeId = 'liquid-night';

export function themeById(id: string | undefined): ThemeDefinition {
  const found = THEMES.find((theme) => theme.id === id);
  return found ?? (THEMES.find((theme) => theme.id === DEFAULT_THEME) as ThemeDefinition);
}

/**
 * Theme family -> stored key -> choice id, so a choice holds across a family's modes. The key is the
 * option's id; a pick that a choice other than the default brings has that choice's id after it
 * (`colour-mist`), so each background keeps its own colour.
 */
export type ThemeOptions = Record<string, Record<string, string>>;

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : {};

const keyUnder = (parent: ThemeOption, choice: ThemeChoice, option: ThemeOption) =>
  choice.id === parent.default ? option.id : `${option.id}-${choice.id}`;

/** Every option a theme can offer, by the key its choice is stored under. */
function* everyOption(
  options: readonly ThemeOption[],
  keyOf = (option: ThemeOption) => option.id,
): Generator<[key: string, option: ThemeOption]> {
  for (const option of options) {
    yield [keyOf(option), option];
    for (const choice of option.choices)
      yield* everyOption(choice.options ?? [], (inner) => keyUnder(option, choice, inner));
  }
}

/** Keeps only the families, options and choices that exist; what is dropped takes nothing with it. */
export function coerceThemeOptions(value: unknown): ThemeOptions {
  const out: ThemeOptions = {};
  for (const theme of THEMES) {
    const stored = record(record(value)[theme.family]);
    const kept = [...everyOption(theme.options)].flatMap(([key, option]) => {
      const choice = option.choices.find((c) => c.id === stored[key]);
      return choice ? [[key, choice.id]] : [];
    });
    if (kept.length > 0) out[theme.family] = { ...out[theme.family], ...Object.fromEntries(kept) };
  }
  return out;
}

export interface ThemePick {
  /** What its choice is stored under. */
  key: string;
  option: ThemeOption;
  /** The choice in force: the stored one, else the default. */
  value: string;
}

/** The options a theme offers with what is chosen now, the ones a choice brings right after it. */
export function themePicks(theme: ThemeDefinition, stored: ThemeOptions): ThemePick[] {
  const values = stored[theme.family] ?? {};
  const offered = (
    options: readonly ThemeOption[],
    keyOf = (option: ThemeOption) => option.id,
  ): ThemePick[] =>
    options.flatMap((option) => {
      const key = keyOf(option);
      const chosen =
        option.choices.find((c) => c.id === values[key]) ??
        option.choices.find((c) => c.id === option.default);
      if (!chosen) return [];
      const inner = offered(chosen.options ?? [], (next) => keyUnder(option, chosen, next));
      return [{ key, option, value: chosen.id }, ...inner];
    });
  return offered(theme.options);
}

/** Option id -> the choice in force, for each option on offer. */
export function themeOptionValues(
  theme: ThemeDefinition,
  stored: ThemeOptions,
): Record<string, string> {
  return Object.fromEntries(
    themePicks(theme, stored).map(({ option, value }) => [option.id, value]),
  );
}
