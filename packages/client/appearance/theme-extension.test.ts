// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { coerceSettings, DEFAULT_SETTINGS } from '../../workspace/settings';
import {
  coerceThemeOptions,
  THEMES,
  type ThemeDefinition,
  type ThemeId,
  themeById,
  themeOptionValues,
} from '../../workspace/themes/registry';
import { buildMermaidConfig } from '../diagrams/mermaid-theme';
import { ensureTheme } from '../monaco/monaco-theme';
import { domValues } from '../settings/settings';
import { coupleThemeDefaults, themeScheme } from './themes';

const defineTheme = vi.hoisted(() => vi.fn());
vi.mock('monaco-editor', () => ({ editor: { defineTheme } }));

// ADR 0010: a second theme is a registry entry and a theme.css. This is the entry, a light mode of
// the same family; nothing below is told about it in any other way.
const [night] = THEMES;
const day: ThemeDefinition = {
  ...night,
  id: 'test-day' as ThemeId,
  label: 'Test Day',
  scheme: 'light',
  ground: '#f4f4f8',
  surfaceColor: '#ffffff',
};
(THEMES as ThemeDefinition[]).push(day);

const picked = { liquid: { colour: 'ember' } };

describe('a theme added to the registry', () => {
  it('is kept when stored, and seeds the unpinned settings', () => {
    const settings = coerceSettings({ theme: day.id, themeOptions: picked });
    expect(settings).toMatchObject({ theme: day.id, surfaceColor: day.surfaceColor });
    expect(coupleThemeDefaults(DEFAULT_SETTINGS, { theme: day.id }).surfaceColor).toBe('#ffffff');
  });

  it('keeps the colour picked in the other mode of its family', () => {
    expect(coerceThemeOptions(picked)).toEqual(picked);
    expect(themeOptionValues(themeById(day.id), picked)).toEqual({
      background: 'liquid-night',
      colour: 'ember',
    });
  });

  it('reaches <html> as attributes its theme.css selects on', () => {
    expect(domValues({ ...DEFAULT_SETTINGS, theme: day.id, themeOptions: picked })).toMatchObject({
      theme: day.id,
      family: 'liquid',
      ground: 'scene',
      'data-opt-colour': 'ember',
    });
  });

  it('turns the built-in palettes of Monaco and Mermaid light', () => {
    expect(themeScheme(day.id)).toBe('light');
    expect(themeScheme(night.id)).toBe('dark');
    document.documentElement.dataset.theme = day.id;
    ensureTheme();
    expect(defineTheme.mock.lastCall?.[1]).toMatchObject({ base: 'vs' });
    const style = getComputedStyle(document.documentElement);
    expect(buildMermaidConfig(style, themeScheme()).themeVariables.darkMode).toBe(false);
  });
});

describe('a stored theme that was removed', () => {
  it('is read as the default, keeping only what was pinned', () => {
    const stored = { theme: 'neon', fontMono: 'jetbrains', iconPack: 'minimal' };
    expect(coerceSettings(stored)).toMatchObject({
      theme: night.id,
      fontMono: night.fontMono,
      iconPack: night.iconPack,
    });
    expect(coerceSettings({ ...stored, fontMonoPinned: true, iconPackPinned: true })).toMatchObject(
      { theme: night.id, fontMono: 'jetbrains', iconPack: 'minimal' },
    );
  });

  it('drops options no theme declares', () => {
    expect(coerceThemeOptions({ liquid: { colour: 'teal', glow: 'on' }, neon: {} })).toEqual({});
  });
});
