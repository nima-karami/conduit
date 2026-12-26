import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  coerceSettings,
  DEFAULT_SETTINGS,
  FONT_SIZE_SCALE,
  parseAutoSaveDelayInput,
  restoreSettings,
  serializeSettings,
  settingsSerializer,
} from './settings';

describe('settings persistence', () => {
  it('keeps old wallpaper preferences on disk for rollback without exposing them to the renderer', () => {
    const wallpaper = {
      background: 'custom',
      customShader: 'void main(){}',
      bgBlur: 8,
      bgIntensity: 'vivid',
      surfaceOpacity: 0.6,
    };
    const original = JSON.stringify({ version: 1, settings: { ...wallpaper, extra: true } });
    const active = restoreSettings(original);
    expect(active).toEqual(DEFAULT_SETTINGS);
    const updated = { ...active, reduceMotion: true };
    const saved = settingsSerializer(original)(updated);
    expect(JSON.parse(saved).settings).toEqual({ ...updated, ...wallpaper });
    expect(restoreSettings(saved)).toEqual(updated);
    expect(settingsSerializer(undefined)(updated)).toBe(serializeSettings(updated));
  });

  it('returns defaults for undefined / malformed blobs', () => {
    expect(restoreSettings(undefined)).toEqual(DEFAULT_SETTINGS);
    expect(restoreSettings('not json')).toEqual(DEFAULT_SETTINGS);
    expect(restoreSettings('{"version":999,"settings":{}}')).toEqual(DEFAULT_SETTINGS);
  });

  it('round-trips a full settings object', () => {
    // All four theme-seeded axes follow the theme while unpinned, so a round-trip subject
    // has to be self-consistent.
    const s = {
      ...DEFAULT_SETTINGS,
      themeOptions: { liquid: { colour: 'lagoon' } },
      iconPack: 'minimal' as const,
      density: 'compact' as const,
      leftWidth: 300,
    };
    expect(restoreSettings(serializeSettings(s))).toEqual(s);
  });

  it('restores lastSeenVersion while old settings files omit it safely', () => {
    expect(restoreSettings(undefined).lastSeenVersion).toBeUndefined();
    const restored = restoreSettings(
      JSON.stringify({ version: 1, settings: { lastSeenVersion: '0.53.0' } }),
    );
    expect(restored.lastSeenVersion).toBe('0.53.0');
    expect(
      restoreSettings(
        JSON.stringify({ version: 1, settings: { lastSeenVersion: '0.54.0-beta.1' } }),
      ).lastSeenVersion,
    ).toBeUndefined();
    expect(
      restoreSettings(JSON.stringify({ version: 1, settings: { lastSeenVersion: '../bad' } }))
        .lastSeenVersion,
    ).toBeUndefined();
  });

  // ADR 0010: a theme that was removed is read as the default, and only what was pinned stays.
  describe('reads a removed theme as the default', () => {
    const at = (settings: Record<string, unknown>) =>
      restoreSettings(JSON.stringify({ version: 1, settings }));

    it('maps every removed or unknown id to the default', () => {
      for (const id of ['aero', 'aero-dark', 'neon', 'paper', 'midnight', 'not-a-theme']) {
        expect(at({ theme: id }).theme, id).toBe(DEFAULT_SETTINGS.theme);
      }
    });

    it('follows the theme for the code surface unless the axis is pinned', () => {
      const seeded = at({ theme: 'neon', surfaceColor: '#06050c' });
      expect(seeded.surfaceColor).toBe(DEFAULT_SETTINGS.surfaceColor);
      expect(seeded.surfaceColorPinned).toBe(false);

      const pinned = at({ theme: 'neon', surfaceColor: '#112233', surfaceColorPinned: true });
      expect(pinned.surfaceColor).toBe('#112233');
    });

    // Installs written before the pin flags existed carry none, so the pin is inferred from
    // the colour: nobody was ever handed '#112233' by default, so it was typed in.
    it('keeps a customised surface colour from before the pin flags', () => {
      const custom = at({ theme: 'nord', surfaceColor: '#112233' });
      expect(custom.surfaceColor).toBe('#112233');
      expect(custom.surfaceColorPinned).toBe(true);

      expect(at({ theme: 'nord', surfaceColor: '#0a0b0e' }).surfaceColorPinned).toBe(false);
    });

    it('lets the icon pack of a removed theme go, unless pinned', () => {
      expect(at({ theme: 'neon', iconPack: 'minimal' }).iconPack).toBe('colored');
      expect(at({ theme: 'neon', iconPack: 'none', iconPackPinned: true }).iconPack).toBe('none');
      // On a current theme a stored pack is a choice, whoever wrote it.
      const theme = DEFAULT_SETTINGS.theme;
      expect(at({ theme, iconPack: 'minimal' }).iconPack).toBe('minimal');
      expect(at({ theme, iconPack: 'sparkles' }).iconPack).toBe('colored');
    });

    it('applies the theme font pair unless the axis is pinned', () => {
      const inherited = at({ theme: 'contrast', fontUi: 'hanken', fontMono: 'firacode' });
      expect(inherited.fontUi).toBe('inter');
      expect(inherited.fontMono).toBe('plexmono');

      // Pinned per axis, not as a pair.
      const half = at({
        theme: 'neon',
        fontUi: 'hanken',
        fontUiPinned: true,
        fontMono: 'firacode',
      });
      expect(half.fontUi).toBe('hanken');
      expect(half.fontMono).toBe('plexmono');
    });
  });

  it('defaults osAttention to true (T1A)', () => {
    expect(DEFAULT_SETTINGS.osAttention).toBe(true);
    // missing from persisted payload -> default on
    expect(restoreSettings(JSON.stringify({ version: 1, settings: {} })).osAttention).toBe(true);
  });

  it('round-trips osAttention=false and validates as boolean (T1A)', () => {
    const off = restoreSettings(JSON.stringify({ version: 1, settings: { osAttention: false } }));
    expect(off.osAttention).toBe(false);
    // non-boolean -> default true
    const bad = restoreSettings(JSON.stringify({ version: 1, settings: { osAttention: 'no' } }));
    expect(bad.osAttention).toBe(true);
  });

  it('defaults autoRelaunchStale to false (T1B)', () => {
    expect(DEFAULT_SETTINGS.autoRelaunchStale).toBe(false);
    // missing from persisted payload -> default off (safe: never auto-relaunch without opt-in)
    expect(restoreSettings(JSON.stringify({ version: 1, settings: {} })).autoRelaunchStale).toBe(
      false,
    );
  });

  it('round-trips autoRelaunchStale=true and validates as boolean (T1B)', () => {
    const on = restoreSettings(
      JSON.stringify({ version: 1, settings: { autoRelaunchStale: true } }),
    );
    expect(on.autoRelaunchStale).toBe(true);
    // non-boolean -> default false
    const bad = restoreSettings(
      JSON.stringify({ version: 1, settings: { autoRelaunchStale: 'yes' } }),
    );
    expect(bad.autoRelaunchStale).toBe(false);
  });

  it('merges partial settings onto defaults and drops unknown keys', () => {
    const blob = JSON.stringify({
      version: 1,
      settings: { theme: 'aero', density: 'compact', bogus: 42 },
    });
    const out = restoreSettings(blob);
    expect(out.density).toBe('compact');
    expect(out.fontUi).toBe(DEFAULT_SETTINGS.fontUi);
    expect((out as unknown as Record<string, unknown>).bogus).toBeUndefined();
  });

  it('validates behaviour booleans and defaultAgentId', () => {
    const blob = JSON.stringify({
      version: 1,
      settings: {
        restoreSessions: 'yes',
        autoSwitchSession: false,
        reduceMotion: true,
        defaultAgentId: 'shell:pwsh',
      },
    });
    const out = restoreSettings(blob);
    expect(out.restoreSessions).toBe(true); // 'yes' invalid -> default true
    expect(out.autoSwitchSession).toBe(false);
    expect(out.reduceMotion).toBe(true);
    expect(out.confirmCloseRunning).toBe(true); // missing -> default
    expect(out.defaultAgentId).toBe('shell:pwsh');
  });

  it('defaults wordWrap off and validates it as a boolean', () => {
    expect(DEFAULT_SETTINGS.wordWrap).toBe(false);
    // missing -> default off
    expect(restoreSettings(JSON.stringify({ version: 1, settings: {} })).wordWrap).toBe(false);
    // explicit true round-trips
    expect(
      restoreSettings(JSON.stringify({ version: 1, settings: { wordWrap: true } })).wordWrap,
    ).toBe(true);
    // non-boolean -> default off
    expect(
      restoreSettings(JSON.stringify({ version: 1, settings: { wordWrap: 'on' } })).wordWrap,
    ).toBe(false);
  });

  it('defaults panel visibility to all-shown and validates the flags as booleans', () => {
    expect(DEFAULT_SETTINGS.sidebarCollapsed).toBe(false);
    expect(DEFAULT_SETTINGS.explorerCollapsed).toBe(false);
    // missing -> default shown
    const missing = restoreSettings(JSON.stringify({ version: 1, settings: {} }));
    expect(missing.sidebarCollapsed).toBe(false);
    expect(missing.explorerCollapsed).toBe(false);
    // explicit hidden round-trips (visibility persists across reload)
    const hidden = restoreSettings(
      JSON.stringify({ version: 1, settings: { sidebarCollapsed: true, explorerCollapsed: true } }),
    );
    expect(hidden.sidebarCollapsed).toBe(true);
    expect(hidden.explorerCollapsed).toBe(true);
    // non-boolean -> default shown
    const bad = restoreSettings(
      JSON.stringify({ version: 1, settings: { explorerCollapsed: 'yes' } }),
    );
    expect(bad.explorerCollapsed).toBe(false);
  });

  it("defaults the shared surface colour to the default theme's ink", () => {
    expect(DEFAULT_SETTINGS.surfaceColor).toBe('#060608');
    expect(DEFAULT_SETTINGS.codeOpacity).toBe(1);
    const out = restoreSettings(JSON.stringify({ version: 1, settings: {} }));
    expect(out.surfaceColor).toBe('#060608'); // missing -> default (back-compat)
    expect(out.codeOpacity).toBe(1);
  });

  it('validates the shared surface colour as a #rrggbb hex', () => {
    const at = (v: unknown) =>
      restoreSettings(JSON.stringify({ version: 1, settings: { surfaceColor: v } })).surfaceColor;
    expect(at('#1A2B3C')).toBe('#1A2B3C'); // valid hex round-trips (case preserved)
    expect(at('red')).toBe('#060608'); // named colour -> default
    expect(at('#fff')).toBe('#060608'); // shorthand -> default
    expect(at('#xyzxyz')).toBe('#060608'); // non-hex -> default
    expect(at(123)).toBe('#060608'); // non-string -> default
  });

  it('migrates the legacy codeBg key into the shared surfaceColor (I1)', () => {
    // Existing user with a custom round-1 code-block colour but no surfaceColor key:
    // the colour must carry over to the shared setting, not reset to the default.
    const legacy = restoreSettings(JSON.stringify({ version: 1, settings: { codeBg: '#112233' } }));
    expect(legacy.surfaceColor).toBe('#112233');

    // An invalid legacy value falls back to the default.
    const bad = restoreSettings(JSON.stringify({ version: 1, settings: { codeBg: 'nope' } }));
    expect(bad.surfaceColor).toBe('#060608');

    // A valid new surfaceColor wins over a legacy codeBg if both are present.
    const both = restoreSettings(
      JSON.stringify({ version: 1, settings: { surfaceColor: '#445566', codeBg: '#112233' } }),
    );
    expect(both.surfaceColor).toBe('#445566');

    // An invalid surfaceColor falls back to the legacy codeBg before the default.
    const fallback = restoreSettings(
      JSON.stringify({ version: 1, settings: { surfaceColor: 'bad', codeBg: '#778899' } }),
    );
    expect(fallback.surfaceColor).toBe('#778899');
  });

  it('clamps code-block opacity to 0..1', () => {
    const at = (v: unknown) =>
      restoreSettings(JSON.stringify({ version: 1, settings: { codeOpacity: v } })).codeOpacity;
    expect(at(0)).toBe(0);
    expect(at(0.5)).toBe(0.5);
    expect(at(-1)).toBe(0);
    expect(at(2)).toBe(1);
    expect(at('x')).toBe(1); // non-number -> default
  });

  it('round-trips custom code-block styling', () => {
    const s = {
      ...DEFAULT_SETTINGS,
      surfaceColor: '#112233',
      surfaceColorPinned: true,
      codeOpacity: 0.4,
    };
    expect(restoreSettings(serializeSettings(s))).toEqual(s);
  });

  it('defaults the interface font size to medium (a no-op scale of 1)', () => {
    expect(DEFAULT_SETTINGS.fontSize).toBe('medium');
    expect(FONT_SIZE_SCALE.medium).toBe(1);
    // missing -> default medium (migration-safe: existing payloads keep their look)
    expect(restoreSettings(JSON.stringify({ version: 1, settings: {} })).fontSize).toBe('medium');
  });

  it('whitelists the font-size step, falling back to the default for bad values', () => {
    const at = (v: unknown) =>
      restoreSettings(JSON.stringify({ version: 1, settings: { fontSize: v } })).fontSize;
    expect(at('small')).toBe('small');
    expect(at('large')).toBe('large');
    expect(at('xlarge')).toBe('xlarge');
    expect(at('huge')).toBe('medium'); // unknown step -> default
    expect(at(2)).toBe('medium'); // non-string -> default
    expect(at(null)).toBe('medium'); // null -> default
  });

  it('round-trips a non-default font size and maps every step to a finite scale', () => {
    const s = { ...DEFAULT_SETTINGS, fontSize: 'xlarge' as const };
    expect(restoreSettings(serializeSettings(s))).toEqual(s);
    // Every step has a positive, finite multiplier; small < medium < large < xlarge.
    expect(FONT_SIZE_SCALE.small).toBeLessThan(FONT_SIZE_SCALE.medium);
    expect(FONT_SIZE_SCALE.medium).toBeLessThan(FONT_SIZE_SCALE.large);
    expect(FONT_SIZE_SCALE.large).toBeLessThan(FONT_SIZE_SCALE.xlarge);
    for (const v of Object.values(FONT_SIZE_SCALE)) {
      expect(Number.isFinite(v)).toBe(true);
      expect(v).toBeGreaterThan(0);
    }
  });

  it('defaults the right-pane tab to files and validates the union', () => {
    expect(DEFAULT_SETTINGS.rightPaneTab).toBe('files');
    // missing -> default files (existing users with no field open on Files)
    expect(restoreSettings(JSON.stringify({ version: 1, settings: {} })).rightPaneTab).toBe(
      'files',
    );
    // a valid 'changes' is preserved (remembered last choice)
    expect(
      restoreSettings(JSON.stringify({ version: 1, settings: { rightPaneTab: 'changes' } }))
        .rightPaneTab,
    ).toBe('changes');
    // invalid value -> default files
    expect(
      restoreSettings(JSON.stringify({ version: 1, settings: { rightPaneTab: 'search' } }))
        .rightPaneTab,
    ).toBe('files');
    // non-string -> default files
    expect(
      restoreSettings(JSON.stringify({ version: 1, settings: { rightPaneTab: 3 } })).rightPaneTab,
    ).toBe('files');
  });

  it('has the right pane read its view from App, with no local tab alias or state', () => {
    const src = readFileSync(join(__dirname, '../client/shell/right-pane.tsx'), 'utf8');
    expect(src).toContain('useWorkbenchChromeState()');
    expect(src).not.toContain('type RightTab');
    expect(src).not.toMatch(/useState<RightPaneTab>/);
  });

  it('rejects invalid enum values and clamps widths', () => {
    const blob = JSON.stringify({
      version: 1,
      settings: { density: 'huge', background: 'lava', leftWidth: 9999, rightWidth: 10 },
    });
    const out = restoreSettings(blob);
    expect(out.density).toBe(DEFAULT_SETTINGS.density);
    expect(out).not.toHaveProperty('background');
    expect(out.leftWidth).toBe(640); // clamped to max
    expect(out.rightWidth).toBe(180); // clamped to min
  });
});

describe('auto-save settings', () => {
  it('autoSave defaults to off and rejects unknown modes', () => {
    expect(DEFAULT_SETTINGS.autoSave).toBe('off');
    expect(coerceSettings({ autoSave: 'sometimes' }).autoSave).toBe('off');
    expect(coerceSettings({ autoSave: 'onFocusChange' }).autoSave).toBe('onFocusChange');
  });

  it('autoSaveDelay clamps and rounds', () => {
    expect(DEFAULT_SETTINGS.autoSaveDelay).toBe(1000);
    expect(coerceSettings({ autoSaveDelay: 50 }).autoSaveDelay).toBe(100);
    expect(coerceSettings({ autoSaveDelay: 99999 }).autoSaveDelay).toBe(60000);
    expect(coerceSettings({ autoSaveDelay: 1234.6 }).autoSaveDelay).toBe(1235);
    expect(coerceSettings({ autoSaveDelay: 'x' }).autoSaveDelay).toBe(1000);
  });

  it('parseAutoSaveDelayInput validates field input', () => {
    expect(parseAutoSaveDelayInput('2000')).toBe(2000);
    expect(parseAutoSaveDelayInput(' 300 ')).toBe(300);
    for (const bad of ['', 'abc', '1.5', '50', '60001'])
      expect(parseAutoSaveDelayInput(bad)).toBeNull();
  });
});

describe('conduit MCP settings', () => {
  it('conduitMcp defaults true and coerces', () => {
    expect(DEFAULT_SETTINGS.conduitMcp).toBe(true);
    expect(restoreSettings(JSON.stringify({ version: 1, settings: {} })).conduitMcp).toBe(true);
    expect(coerceSettings({ conduitMcp: false }).conduitMcp).toBe(false);
    expect(coerceSettings({ conduitMcp: 'no' }).conduitMcp).toBe(true);
  });

  it("rightPaneTab 'messages' survives restoreSettings", () => {
    const blob = serializeSettings({ ...DEFAULT_SETTINGS, rightPaneTab: 'messages' });
    expect(restoreSettings(blob).rightPaneTab).toBe('messages');
  });
});

describe('settings under the agent tree (sidebar-agent-tree plan T1.2/T1.3)', () => {
  it('legacy card and sort settings are still read, unchanged, with no layout rev bump', () => {
    const legacy = {
      cardTitle: 'folder',
      cardSubtitle: 'live',
      cardDetail: 'time',
      cardLayoutRev: 2,
      sessionSort: 'name',
    } as const;
    const restored = restoreSettings(JSON.stringify({ version: 1, settings: legacy }));
    expect(restored).toMatchObject(legacy);
    expect(DEFAULT_SETTINGS.cardLayoutRev).toBe(2);
  });

  it('open state and remembered view stay the two persisted panel facts', () => {
    const blob = serializeSettings({
      ...DEFAULT_SETTINGS,
      explorerCollapsed: true,
      rightPaneTab: 'changes',
    });
    expect(restoreSettings(blob)).toMatchObject({
      explorerCollapsed: true,
      rightPaneTab: 'changes',
    });
  });

  it('no selected Space or seen state is ever a global setting', () => {
    const keys = Object.keys(DEFAULT_SETTINGS);
    for (const k of ['sidebarUi', 'selectedSpace', 'selection', 'seen', 'stateSince', 'pinnedIds'])
      expect(keys).not.toContain(k);
    expect(
      coerceSettings({ sidebarUi: { selection: { kind: 'all' } }, seen: { a: 1 } }),
    ).not.toHaveProperty('sidebarUi');
  });
});
