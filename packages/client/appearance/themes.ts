// The font pickers' lists, and how a theme switch carries its defaults. The themes themselves are
// in packages/workspace/themes/registry.ts.

import type { AppSettings } from '@conduit/workspace/settings';
import { THEMES, type ThemeDefinition, themeById } from '@conduit/workspace/themes';

export interface FontDef {
  id: string;
  label: string;
  stack: string;
  /** Has a face in fonts.css, so the boot load can expect one (an empty load is a failure). */
  bundled: boolean;
}

export const UI_FONTS: FontDef[] = [
  {
    id: 'hanken',
    label: 'Hanken Grotesk',
    stack: "'Hanken Grotesk', system-ui, sans-serif",
    bundled: true,
  },
  { id: 'inter', label: 'Inter', stack: "'Inter', system-ui, sans-serif", bundled: true },
  {
    id: 'plexsans',
    label: 'IBM Plex Sans',
    stack: "'IBM Plex Sans', system-ui, sans-serif",
    bundled: true,
  },
  {
    id: 'system',
    label: 'System UI',
    stack: 'system-ui, -apple-system, sans-serif',
    bundled: false,
  },
  { id: 'figtree', label: 'Figtree', stack: "'Figtree', system-ui, sans-serif", bundled: true },
  {
    id: 'chakra',
    label: 'Chakra Petch',
    stack: "'Chakra Petch', system-ui, sans-serif",
    bundled: true,
  },
];

// Bundled Cascadia Mono fills ❯ ● and braille the chosen face may lack; Segoe UI Symbol then wins
// over the colour-emoji face Chromium would otherwise pick for ✔ ⚠ ⏺ ⎿ ✻ (spec 2026-11-02 §8).
export const TERMINAL_FALLBACK = "'Cascadia Mono', 'Segoe UI Symbol', ui-monospace, monospace";

export const MONO_FONTS: FontDef[] = [
  {
    id: 'jetbrains',
    label: 'JetBrains Mono',
    stack: `'JetBrains Mono', ${TERMINAL_FALLBACK}`,
    bundled: true,
  },
  { id: 'firacode', label: 'Fira Code', stack: `'Fira Code', ${TERMINAL_FALLBACK}`, bundled: true },
  {
    id: 'plexmono',
    label: 'IBM Plex Mono',
    stack: `'IBM Plex Mono', ${TERMINAL_FALLBACK}`,
    bundled: true,
  },
];

/**
 * The four theme-seeded axes: UI font, mono font, code surface and icon pack. Switching
 * theme applies that theme's values, but a value the user picked explicitly wins and
 * sticks. Without the pinned flags this is lossy in one direction or the other:
 * always-write destroys a chosen font on the next theme switch, never-write leaves the
 * new theme in the old theme's font and icons for every existing user (token
 * contract, "themes and fonts are coupled, and the picker still wins"; blockers Q1).
 *
 * Pure so the rule is testable without a DOM: takes the current settings and the patch a
 * control produced, and returns the patch to actually apply.
 */
export function coupleThemeDefaults(
  prev: AppSettings,
  patch: Partial<AppSettings>,
): Partial<AppSettings> {
  // Setting a value pins its axis — unless the patch names the flag itself, which is how
  // "reset to theme" hands back an axis (a new value AND pinned: false in one patch).
  const out = { ...patch };
  const pins = [
    ['fontUi', 'fontUiPinned'],
    ['fontMono', 'fontMonoPinned'],
    ['surfaceColor', 'surfaceColorPinned'],
    ['iconPack', 'iconPackPinned'],
  ] as const;
  for (const [axis, flag] of pins) {
    if (patch[axis] !== undefined && patch[flag] === undefined) out[flag] = true;
  }
  if (patch.theme !== undefined) {
    const theme = THEMES.find((t) => t.id === patch.theme);
    if (theme) {
      if (!(out.fontUiPinned ?? prev.fontUiPinned)) out.fontUi = theme.fontUi;
      if (!(out.fontMonoPinned ?? prev.fontMonoPinned)) out.fontMono = theme.fontMono;
      if (!(out.surfaceColorPinned ?? prev.surfaceColorPinned)) {
        out.surfaceColor = theme.surfaceColor;
      }
      if (!(out.iconPackPinned ?? prev.iconPackPinned)) out.iconPack = theme.iconPack;
    }
  }
  return out;
}

/** Changes whenever the colours read off <html> do: what a surface that copies them re-reads on. */
export function paletteKey(settings: Pick<AppSettings, 'theme' | 'themeOptions'>): string {
  return `${settings.theme}:${JSON.stringify(settings.themeOptions)}`;
}

/** Light or dark, for what draws with a built-in palette of its own (Monaco, Mermaid). */
export function themeScheme(
  id: string | undefined = document.documentElement.dataset?.theme,
): ThemeDefinition['scheme'] {
  return themeById(id).scheme;
}
