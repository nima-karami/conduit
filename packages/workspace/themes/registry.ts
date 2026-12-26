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

export interface ThemeOption {
  id: string;
  label: string;
  default: string;
  choices: readonly { id: string; label: string; swatch: string }[];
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
        id: 'colour',
        label: 'Colour',
        default: 'magenta',
        choices: [
          hue('magenta', 'Magenta', '#ff4f90'),
          hue('violet', 'Violet', '#9a7bff'),
          hue('ember', 'Ember', '#ff8446'),
          hue('lagoon', 'Lagoon', '#4fd8c5'),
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

/** Theme family -> option id -> choice id, so a choice holds across a family's modes. */
export type ThemeOptions = Record<string, Record<string, string>>;

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : {};

/** Keeps only the families, options and choices that exist. */
export function coerceThemeOptions(value: unknown): ThemeOptions {
  const out: ThemeOptions = {};
  for (const theme of THEMES) {
    const stored = record(record(value)[theme.family]);
    const kept = theme.options.flatMap((option) => {
      const choice = option.choices.find((c) => c.id === stored[option.id]);
      return choice ? [[option.id, choice.id]] : [];
    });
    if (kept.length > 0) out[theme.family] = { ...out[theme.family], ...Object.fromEntries(kept) };
  }
  return out;
}

/** The choice in force for each of a theme's options: the stored one, else its default. */
export function themeOptionValues(
  theme: ThemeDefinition,
  stored: ThemeOptions,
): Record<string, string> {
  return Object.fromEntries(
    theme.options.map((option) => [option.id, stored[theme.family]?.[option.id] ?? option.default]),
  );
}
