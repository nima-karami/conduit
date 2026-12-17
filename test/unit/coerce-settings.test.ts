import { describe, expect, it } from 'vitest';
import { DEFAULT_TOOL_POLICY } from '../../src/conduit-mcp/tool-policy';
import {
  coerceSettings,
  DEFAULT_SETTINGS,
  restoreSettings,
  serializeSettings,
} from '../../src/settings';

// Helper: run coerceSettings on a partial plain object, merging it over an empty base.
const coerce = (partial: Record<string, unknown>) => coerceSettings(partial);

describe('coerceSettings — unknown keys dropped', () => {
  it('drops keys not present in AppSettings', () => {
    const result = coerce({ bogus: 42, evil: 'inject', theme: 'neon' });
    expect((result as unknown as Record<string, unknown>).bogus).toBeUndefined();
    expect((result as unknown as Record<string, unknown>).evil).toBeUndefined();
    expect(result.theme).toBe('neon');
  });

  it('returns pure DEFAULT_SETTINGS for an empty payload', () => {
    expect(coerce({})).toEqual(DEFAULT_SETTINGS);
  });
});

describe('coerceSettings — valid values pass through', () => {
  it('round-trips a fully-specified valid payload', () => {
    const payload: Record<string, unknown> = {
      theme: 'neon',
      fontUi: 'hanken',
      fontUiPinned: true,
      fontMono: 'jetbrains',
      fontMonoPinned: true,
      density: 'compact',
      background: 'mesh',
      bgIntensity: 'vivid',
      bgBlur: 12,
      surfaceOpacity: 0.5,
      surfaceColor: '#112233',
      codeOpacity: 0.8,
      customShader: 'void main(){}',
      leftWidth: 300,
      rightWidth: 400,
      layout: DEFAULT_SETTINGS.layout,
      sidebarCollapsed: true,
      explorerCollapsed: false,
      cardTitle: 'folder',
      cardSubtitle: 'status',
      cardDetail: 'none',
      sessionSort: 'active',
      sessionGroupByProject: false,
      shortcuts: { 'new-session': 'ctrl+n' },
      defaultAgentId: 'shell:pwsh',
      restoreSessions: false,
      autoSwitchSession: false,
      confirmCloseRunning: false,
      reduceMotion: true,
      wordWrap: true,
    };
    const result = coerce(payload);
    expect(result.theme).toBe('neon');
    expect(result.density).toBe('compact');
    expect(result.background).toBe('mesh');
    expect(result.bgIntensity).toBe('vivid');
    expect(result.bgBlur).toBe(12);
    expect(result.surfaceOpacity).toBe(0.5);
    expect(result.surfaceColor).toBe('#112233');
    expect(result.codeOpacity).toBe(0.8);
    expect(result.leftWidth).toBe(300);
    expect(result.rightWidth).toBe(400);
    expect(result.sidebarCollapsed).toBe(true);
    expect(result.explorerCollapsed).toBe(false);
    expect(result.cardTitle).toBe('folder');
    expect(result.sessionSort).toBe('active');
    expect(result.sessionGroupByProject).toBe(false);
    expect(result.shortcuts).toEqual({ 'new-session': 'ctrl+n' });
    expect(result.defaultAgentId).toBe('shell:pwsh');
    expect(result.restoreSessions).toBe(false);
    expect(result.wordWrap).toBe(true);
  });
});

describe('coerceSettings — wrong-typed values replaced by defaults', () => {
  it('replaces non-string theme with default', () => {
    expect(coerce({ theme: 42 }).theme).toBe(DEFAULT_SETTINGS.theme);
    expect(coerce({ theme: null }).theme).toBe(DEFAULT_SETTINGS.theme);
    expect(coerce({ theme: '' }).theme).toBe(DEFAULT_SETTINGS.theme); // empty string rejected by str()
  });

  it('replaces non-boolean flags with defaults', () => {
    expect(coerce({ restoreSessions: 'yes' }).restoreSessions).toBe(
      DEFAULT_SETTINGS.restoreSessions,
    );
    expect(coerce({ wordWrap: 1 }).wordWrap).toBe(DEFAULT_SETTINGS.wordWrap);
    expect(coerce({ sidebarCollapsed: 'true' }).sidebarCollapsed).toBe(
      DEFAULT_SETTINGS.sidebarCollapsed,
    );
    expect(coerce({ explorerCollapsed: 0 }).explorerCollapsed).toBe(
      DEFAULT_SETTINGS.explorerCollapsed,
    );
    expect(coerce({ sessionGroupByProject: 'yes' }).sessionGroupByProject).toBe(
      DEFAULT_SETTINGS.sessionGroupByProject,
    );
  });

  it('replaces non-number numeric fields with defaults', () => {
    expect(coerce({ bgBlur: 'lots' }).bgBlur).toBe(DEFAULT_SETTINGS.bgBlur);
    expect(coerce({ surfaceOpacity: 'high' }).surfaceOpacity).toBe(DEFAULT_SETTINGS.surfaceOpacity);
    expect(coerce({ codeOpacity: true }).codeOpacity).toBe(DEFAULT_SETTINGS.codeOpacity);
  });

  it('replaces non-number width fields with defaults', () => {
    expect(coerce({ leftWidth: 'wide' }).leftWidth).toBe(DEFAULT_SETTINGS.leftWidth);
    expect(coerce({ rightWidth: null }).rightWidth).toBe(DEFAULT_SETTINGS.rightWidth);
  });

  it('replaces invalid hex surfaceColor with default', () => {
    expect(coerce({ surfaceColor: 'red' }).surfaceColor).toBe(DEFAULT_SETTINGS.surfaceColor);
    expect(coerce({ surfaceColor: '#fff' }).surfaceColor).toBe(DEFAULT_SETTINGS.surfaceColor);
    expect(coerce({ surfaceColor: '#xyzxyz' }).surfaceColor).toBe(DEFAULT_SETTINGS.surfaceColor);
    expect(coerce({ surfaceColor: 123 }).surfaceColor).toBe(DEFAULT_SETTINGS.surfaceColor);
  });

  it('allows empty string for customShader and defaultAgentId (strOr)', () => {
    expect(coerce({ customShader: '' }).customShader).toBe('');
    expect(coerce({ defaultAgentId: '' }).defaultAgentId).toBe('');
  });
});

describe('coerceSettings — numeric range clamps', () => {
  it('clamps bgBlur to 0..24', () => {
    expect(coerce({ bgBlur: -5 }).bgBlur).toBe(0);
    expect(coerce({ bgBlur: 0 }).bgBlur).toBe(0);
    expect(coerce({ bgBlur: 12 }).bgBlur).toBe(12);
    expect(coerce({ bgBlur: 24 }).bgBlur).toBe(24);
    expect(coerce({ bgBlur: 100 }).bgBlur).toBe(24);
  });

  it('clamps surfaceOpacity to 0..1', () => {
    expect(coerce({ surfaceOpacity: -0.5 }).surfaceOpacity).toBe(0);
    expect(coerce({ surfaceOpacity: 0 }).surfaceOpacity).toBe(0);
    expect(coerce({ surfaceOpacity: 0.7 }).surfaceOpacity).toBe(0.7);
    expect(coerce({ surfaceOpacity: 1 }).surfaceOpacity).toBe(1);
    expect(coerce({ surfaceOpacity: 5 }).surfaceOpacity).toBe(1);
  });

  it('clamps codeOpacity to 0..1', () => {
    expect(coerce({ codeOpacity: -1 }).codeOpacity).toBe(0);
    expect(coerce({ codeOpacity: 2 }).codeOpacity).toBe(1);
  });

  it('clamps leftWidth and rightWidth to 180..640', () => {
    expect(coerce({ leftWidth: 10 }).leftWidth).toBe(180);
    expect(coerce({ leftWidth: 9999 }).leftWidth).toBe(640);
    expect(coerce({ rightWidth: 50 }).rightWidth).toBe(180);
    expect(coerce({ rightWidth: 700 }).rightWidth).toBe(640);
  });
});

describe('coerceSettings — enum whitelisting', () => {
  it('rejects invalid density, uses default', () => {
    expect(coerce({ density: 'huge' }).density).toBe(DEFAULT_SETTINGS.density);
    expect(coerce({ density: 'comfortable' }).density).toBe('comfortable');
    expect(coerce({ density: 'compact' }).density).toBe('compact');
  });

  it('rejects invalid fontSize, uses default (R4.14)', () => {
    expect(coerce({ fontSize: 'huge' }).fontSize).toBe(DEFAULT_SETTINGS.fontSize);
    expect(coerce({ fontSize: 3 }).fontSize).toBe(DEFAULT_SETTINGS.fontSize);
    for (const v of ['small', 'medium', 'large', 'xlarge'] as const) {
      expect(coerce({ fontSize: v }).fontSize).toBe(v);
    }
  });

  it('rejects invalid background type, uses default', () => {
    expect(coerce({ background: 'lava' }).background).toBe(DEFAULT_SETTINGS.background);
    const valid = ['none', 'aurora', 'mesh', 'grid', 'flow', 'shader'] as const;
    for (const v of valid) {
      expect(coerce({ background: v }).background).toBe(v);
    }
  });

  it('rejects invalid bgIntensity, uses default', () => {
    expect(coerce({ bgIntensity: 'extreme' }).bgIntensity).toBe(DEFAULT_SETTINGS.bgIntensity);
    for (const v of ['subtle', 'balanced', 'vivid'] as const) {
      expect(coerce({ bgIntensity: v }).bgIntensity).toBe(v);
    }
  });

  it('rejects invalid sessionSort, uses default', () => {
    expect(coerce({ sessionSort: 'priority' }).sessionSort).toBe(DEFAULT_SETTINGS.sessionSort);
    const valid = ['manual', 'name', 'recent', 'active', 'status', 'project'] as const;
    for (const v of valid) {
      expect(coerce({ sessionSort: v }).sessionSort).toBe(v);
    }
  });

  it('htmlDefaultView defaults to preview and rejects an unknown value', () => {
    expect(coerce({}).htmlDefaultView).toBe('preview');
    expect(coerce({ htmlDefaultView: 'nope' }).htmlDefaultView).toBe('preview');
    expect(coerce({ htmlDefaultView: 42 }).htmlDefaultView).toBe('preview');
    expect(coerce({ htmlDefaultView: 'source' }).htmlDefaultView).toBe('source');
  });

  it('rejects invalid cardTitle/cardSubtitle/cardDetail, uses default', () => {
    expect(coerce({ cardTitle: 'bogus' }).cardTitle).toBe(DEFAULT_SETTINGS.cardTitle);
    expect(coerce({ cardSubtitle: 99 }).cardSubtitle).toBe(DEFAULT_SETTINGS.cardSubtitle);
    expect(coerce({ cardDetail: 'none' }).cardDetail).toBe('none'); // valid value
  });
});

describe('coerceSettings — legacy codeBg migration', () => {
  it('migrates legacy codeBg to surfaceColor when surfaceColor is absent', () => {
    const result = coerce({ codeBg: '#112233' });
    expect(result.surfaceColor).toBe('#112233');
  });

  it('valid surfaceColor wins over legacy codeBg when both present', () => {
    const result = coerce({ surfaceColor: '#445566', codeBg: '#112233' });
    expect(result.surfaceColor).toBe('#445566');
  });

  it('falls back to legacy codeBg when surfaceColor is invalid', () => {
    const result = coerce({ surfaceColor: 'bad', codeBg: '#778899' });
    expect(result.surfaceColor).toBe('#778899');
  });

  it('falls back to default when both surfaceColor and codeBg are invalid', () => {
    const result = coerce({ surfaceColor: 'bad', codeBg: 'also-bad' });
    expect(result.surfaceColor).toBe(DEFAULT_SETTINGS.surfaceColor);
  });

  it('drops the codeBg key from the output (not in AppSettings)', () => {
    const result = coerce({ codeBg: '#112233' }) as unknown as Record<string, unknown>;
    expect(result.codeBg).toBeUndefined();
  });
});

describe('coerceSettings — osAttention setting (T1A)', () => {
  it('defaults osAttention to true', () => {
    expect(coerce({}).osAttention).toBe(true);
  });

  it('round-trips explicit true/false values', () => {
    expect(coerce({ osAttention: true }).osAttention).toBe(true);
    expect(coerce({ osAttention: false }).osAttention).toBe(false);
  });

  it('replaces non-boolean with default (true)', () => {
    expect(coerce({ osAttention: 'yes' }).osAttention).toBe(true);
    expect(coerce({ osAttention: 1 }).osAttention).toBe(true);
    expect(coerce({ osAttention: null }).osAttention).toBe(true);
  });
});

describe('coerceSettings — autoRelaunchStale setting (T1B)', () => {
  it('defaults autoRelaunchStale to false', () => {
    expect(coerce({}).autoRelaunchStale).toBe(false);
  });

  it('round-trips explicit true/false values', () => {
    expect(coerce({ autoRelaunchStale: true }).autoRelaunchStale).toBe(true);
    expect(coerce({ autoRelaunchStale: false }).autoRelaunchStale).toBe(false);
  });

  it('replaces non-boolean with default (false)', () => {
    expect(coerce({ autoRelaunchStale: 'yes' }).autoRelaunchStale).toBe(false);
    expect(coerce({ autoRelaunchStale: 1 }).autoRelaunchStale).toBe(false);
    expect(coerce({ autoRelaunchStale: null }).autoRelaunchStale).toBe(false);
  });
});

describe('coerceSettings — logging settings (Slice A)', () => {
  it('defaults logging to true and logLevel to info', () => {
    expect(coerce({}).logging).toBe(true);
    expect(coerce({}).logLevel).toBe('info');
  });

  it('round-trips a valid logging toggle', () => {
    expect(coerce({ logging: false }).logging).toBe(false);
    expect(coerce({ logging: true }).logging).toBe(true);
  });

  it('replaces a non-boolean logging value with the default (true)', () => {
    expect(coerce({ logging: 'yes' }).logging).toBe(true);
    expect(coerce({ logging: 1 }).logging).toBe(true);
  });

  it('whitelists every valid logLevel', () => {
    for (const v of ['off', 'error', 'warn', 'info', 'debug', 'trace'] as const) {
      expect(coerce({ logLevel: v }).logLevel).toBe(v);
    }
  });

  it('rejects an invalid logLevel, uses default (info)', () => {
    expect(coerce({ logLevel: 'verbose' }).logLevel).toBe('info');
    expect(coerce({ logLevel: 5 }).logLevel).toBe('info');
    expect(coerce({ logLevel: null }).logLevel).toBe('info');
  });
});

describe('coerceSettings — historyDetailHeight (commit-detail resize persistence)', () => {
  it('defaults historyDetailHeight to 300 when absent', () => {
    expect(coerce({}).historyDetailHeight).toBe(300);
    expect(DEFAULT_SETTINGS.historyDetailHeight).toBe(300);
  });

  it('round-trips a valid in-range height', () => {
    expect(coerce({ historyDetailHeight: 480 }).historyDetailHeight).toBe(480);
  });

  it('clamps to [140, 2000]', () => {
    expect(coerce({ historyDetailHeight: 10 }).historyDetailHeight).toBe(140);
    expect(coerce({ historyDetailHeight: 140 }).historyDetailHeight).toBe(140);
    expect(coerce({ historyDetailHeight: 2000 }).historyDetailHeight).toBe(2000);
    expect(coerce({ historyDetailHeight: 99999 }).historyDetailHeight).toBe(2000);
  });

  it('replaces a non-number value with the default (300)', () => {
    expect(coerce({ historyDetailHeight: 'tall' }).historyDetailHeight).toBe(300);
    expect(coerce({ historyDetailHeight: null }).historyDetailHeight).toBe(300);
    expect(coerce({ historyDetailHeight: Number.NaN }).historyDetailHeight).toBe(300);
  });
});

describe("coerceSettings — legacy background 'custom' → 'shader' migration (R4.9)", () => {
  it("maps the dropped 'custom' background to 'shader'", () => {
    expect(coerce({ background: 'custom' }).background).toBe('shader');
  });

  it("preserves the customShader source while migrating 'custom' → 'shader'", () => {
    const result = coerce({ background: 'custom', customShader: 'void main(){}' });
    expect(result.background).toBe('shader');
    expect(result.customShader).toBe('void main(){}');
  });

  it('passes the current backdrop kinds through unchanged', () => {
    const kinds = ['none', 'aurora', 'mesh', 'grid', 'flow', 'shader'] as const;
    for (const k of kinds) {
      expect(coerce({ background: k }).background).toBe(k);
    }
  });

  it("no longer accepts 'custom' as a distinct persisted value", () => {
    // After migration the output is never 'custom'.
    expect(coerce({ background: 'custom' }).background).not.toBe('custom');
  });

  it('still falls back to the default for an unknown background', () => {
    expect(coerce({ background: 'lava' }).background).toBe(DEFAULT_SETTINGS.background);
  });
});

describe('editor marker settings', () => {
  it('defaults the minimap and change markers to on', () => {
    const s = coerceSettings({});
    expect(s.editorMinimap).toBe(true);
    expect(s.editorChangeMarkers).toBe(true);
  });

  it('honours an explicit off for each', () => {
    const s = coerceSettings({ editorMinimap: false, editorChangeMarkers: false });
    expect(s.editorMinimap).toBe(false);
    expect(s.editorChangeMarkers).toBe(false);
  });

  it('falls back to the default for a non-boolean value', () => {
    const s = coerceSettings({ editorMinimap: 'yes', editorChangeMarkers: 0 });
    expect(s.editorMinimap).toBe(true);
    expect(s.editorChangeMarkers).toBe(true);
  });
});

describe('review settings', () => {
  it('defaults reviewIgnoreWhitespace off and only accepts a real boolean', () => {
    expect(coerceSettings({}).reviewIgnoreWhitespace).toBe(false);
    expect(coerceSettings({ reviewIgnoreWhitespace: true }).reviewIgnoreWhitespace).toBe(true);
    expect(coerceSettings({ reviewIgnoreWhitespace: 'yes' }).reviewIgnoreWhitespace).toBe(false);
  });
});

describe('autoResume', () => {
  it('defaults to on — the job is to remove the manual step, not relocate it', () => {
    expect(coerceSettings({}).autoResume).toBe('on');
  });

  it('accepts each of the three modes', () => {
    for (const mode of ['on', 'ask', 'off'] as const) {
      expect(coerceSettings({ autoResume: mode }).autoResume).toBe(mode);
    }
  });

  it('migrates the pre-CON-11 autoResumeOnLimit when autoResume is absent', () => {
    expect(coerceSettings({ autoResumeOnLimit: 'arm' }).autoResume).toBe('on');
    expect(coerceSettings({ autoResumeOnLimit: 'offer' }).autoResume).toBe('ask');
    expect(coerceSettings({ autoResumeOnLimit: 'off' }).autoResume).toBe('off');
    expect(coerceSettings({ autoResume: 'off', autoResumeOnLimit: 'arm' }).autoResume).toBe('off');
    expect('autoResumeOnLimit' in coerceSettings({ autoResumeOnLimit: 'arm' })).toBe(false);
  });

  it('falls back to the default for anything else', () => {
    expect(coerceSettings({ autoResume: 'sometimes' }).autoResume).toBe('on');
    expect(coerceSettings({ autoResumeOnLimit: 'sometimes' }).autoResume).toBe('on');
  });

  it('clamps the numeric keys to their ranges (spec §3 "Settings")', () => {
    const lo = coerceSettings({
      autoResumeMarginMs: -5,
      autoResumeMaxAttempts: 0,
      autoResumeVerifyMs: 1,
    });
    expect([lo.autoResumeMarginMs, lo.autoResumeMaxAttempts, lo.autoResumeVerifyMs]).toEqual([
      0, 1, 30_000,
    ]);
    const hi = coerceSettings({
      autoResumeMarginMs: 9e9,
      autoResumeMaxAttempts: 99,
      autoResumeVerifyMs: 9e9,
    });
    expect([hi.autoResumeMarginMs, hi.autoResumeMaxAttempts, hi.autoResumeVerifyMs]).toEqual([
      900_000, 5, 600_000,
    ]);
    const def = coerceSettings({});
    expect([def.autoResumeMarginMs, def.autoResumeMaxAttempts, def.autoResumeVerifyMs]).toEqual([
      120_000, 3, 90_000,
    ]);
  });

  it('keeps a multi-line message and rejects an empty or over-long one', () => {
    expect(coerceSettings({ autoResumeMessage: 'Go on\nplease' }).autoResumeMessage).toBe(
      'Go on\nplease',
    );
    expect(coerceSettings({ autoResumeMessage: '  ' }).autoResumeMessage).toBe('Continue');
    expect(coerceSettings({ autoResumeMessage: 'x'.repeat(16_001) }).autoResumeMessage).toBe(
      'Continue',
    );
  });
});

describe('changesView', () => {
  it('showGitIndicator and multiRepoPicker are dropped', () => {
    const s = coerceSettings({ showGitIndicator: false, multiRepoPicker: true });
    expect('showGitIndicator' in s).toBe(false);
    expect('multiRepoPicker' in s).toBe(false);
  });

  it('multiRepoPicker:false with no changesView → active', () => {
    expect(coerceSettings({ multiRepoPicker: false }).changesView).toBe('active');
  });

  it('stored changesView wins over multiRepoPicker:false', () => {
    expect(coerceSettings({ multiRepoPicker: false, changesView: 'all' }).changesView).toBe('all');
  });

  it('unknown changesView → all', () => {
    expect(coerceSettings({ changesView: 'some' }).changesView).toBe('all');
    expect(coerceSettings({ changesView: 1 }).changesView).toBe('all');
  });

  it('default all', () => {
    expect(coerceSettings({}).changesView).toBe('all');
    expect(DEFAULT_SETTINGS.changesView).toBe('all');
  });
});

describe('session rail settings (mf-sidebar)', () => {
  it('collapsedProjects drops path entries, keeps ids and standalone', () => {
    expect(
      coerceSettings({ collapsedProjects: ['G:/a', 'C:\\b', 'p-1a2b', 'standalone'] })
        .collapsedProjects,
    ).toEqual(['p-1a2b', 'standalone']);
  });

  it('no cardLayoutRev + live → agent, rev 2', () => {
    const s = coerceSettings({ cardSubtitle: 'live' });
    expect(s.cardSubtitle).toBe('agent');
    expect(s.cardLayoutRev).toBe(2);
  });

  it('rev 2 + live stays live', () => {
    expect(coerceSettings({ cardSubtitle: 'live', cardLayoutRev: 2 }).cardSubtitle).toBe('live');
  });

  it('rev 1 + status stays status', () => {
    const s = coerceSettings({ cardSubtitle: 'status', cardLayoutRev: 1 });
    expect(s.cardSubtitle).toBe('status');
    expect(s.cardLayoutRev).toBe(2);
  });

  it('default cardSubtitle is agent, cardLayoutRev 2', () => {
    expect(DEFAULT_SETTINGS.cardSubtitle).toBe('agent');
    expect(DEFAULT_SETTINGS.cardLayoutRev).toBe(2);
    expect(coerceSettings({}).cardSubtitle).toBe('agent');
  });

  it('serializeSettings keeps version 1', () => {
    expect(JSON.parse(serializeSettings(DEFAULT_SETTINGS)).version).toBe(1);
  });
});

describe('coerceSettings — editorSplitRatio', () => {
  it('coerce clamps 0.95 to 0.85 and defaults garbage to 0.5', () => {
    expect(DEFAULT_SETTINGS.editorSplitRatio).toBe(0.5);
    expect(coerce({}).editorSplitRatio).toBe(0.5);
    expect(coerce({ editorSplitRatio: 0.95 }).editorSplitRatio).toBe(0.85);
    expect(coerce({ editorSplitRatio: 0.05 }).editorSplitRatio).toBe(0.15);
    expect(coerce({ editorSplitRatio: 0.37 }).editorSplitRatio).toBe(0.37);
    expect(coerce({ editorSplitRatio: 'wide' }).editorSplitRatio).toBe(0.5);
    expect(coerce({ editorSplitRatio: Number.NaN }).editorSplitRatio).toBe(0.5);
  });
});

describe('coerceSettings — v0.50 mcpTools (tool-policy spec §3.1)', () => {
  it('is read once for the migration and never written back', () => {
    const s = coerceSettings({ mcpTools: { open_session: true, send_message: false } });
    expect('mcpTools' in s).toBe(false);
    expect('mcpTools' in DEFAULT_SETTINGS).toBe(false);
    const written = JSON.parse(serializeSettings(s)) as { settings: Record<string, unknown> };
    expect('mcpTools' in written.settings).toBe(false);
    const back = restoreSettings(serializeSettings(s));
    expect(back.mcpToolPolicy.open_session).toEqual({ access: 'on', when: 'always', move: 'yes' });
    expect(back.mcpToolPolicy.send_message).toEqual({ access: 'off' });
  });
});

describe('coerceSettings — MCP install suggestions', () => {
  it('absent → true and {}', () => {
    const s = coerceSettings({});
    expect(s.mcpInstallSuggest).toBe(true);
    expect(s.mcpInstallPromptDismissed).toEqual({});
    expect(coerceSettings({ mcpInstallSuggest: 'no' }).mcpInstallSuggest).toBe(true);
    expect(coerceSettings({ mcpInstallSuggest: false }).mcpInstallSuggest).toBe(false);
  });

  it('dismissals drop unknown keys and non-true values', () => {
    expect(
      coerceSettings({ mcpInstallPromptDismissed: { codex: true, claude: 1, gemini: true } })
        .mcpInstallPromptDismissed,
    ).toEqual({ codex: true });
    expect(
      coerceSettings({ mcpInstallPromptDismissed: ['codex'] }).mcpInstallPromptDismissed,
    ).toEqual({});
  });

  it('round-trip keeps {codex: true}', () => {
    const s = coerceSettings({
      mcpInstallSuggest: false,
      mcpInstallPromptDismissed: { codex: true },
    });
    const back = restoreSettings(serializeSettings(s));
    expect(back.mcpInstallPromptDismissed).toEqual({ codex: true });
    expect(back.mcpInstallSuggest).toBe(false);
  });

  it('mcpGateMigrated: absent or non-boolean → false; true round-trips', () => {
    expect(coerceSettings({}).mcpGateMigrated).toBe(false);
    expect(coerceSettings({ mcpGateMigrated: 'yes' }).mcpGateMigrated).toBe(false);
    const back = restoreSettings(serializeSettings(coerceSettings({ mcpGateMigrated: true })));
    expect(back.mcpGateMigrated).toBe(true);
  });
});

describe('coerceSettings — mcpToolPolicy (tool-policy spec §3.1)', () => {
  it('mcpToolPolicy absent → defaults; byCli absent → {}', () => {
    const s = coerceSettings({});
    expect(s.mcpToolPolicy).toEqual(DEFAULT_TOOL_POLICY);
    expect(s.mcpToolPolicyByCli).toEqual({});
    expect(DEFAULT_SETTINGS.mcpToolPolicy).toEqual(DEFAULT_TOOL_POLICY);
    expect(DEFAULT_SETTINGS.mcpToolPolicy).not.toBe(DEFAULT_TOOL_POLICY);
    expect(DEFAULT_SETTINGS.mcpToolPolicy.open_file).not.toBe(DEFAULT_TOOL_POLICY.open_file);
  });

  it('v0.50 mcpTools open_session true → {access:on, when:always, move:yes}', () => {
    expect(coerceSettings({ mcpTools: { open_session: true } }).mcpToolPolicy.open_session).toEqual(
      {
        access: 'on',
        when: 'always',
        move: 'yes',
      },
    );
  });

  it('v0.50 send_message false → {access:off}', () => {
    expect(
      coerceSettings({ mcpTools: { send_message: false } }).mcpToolPolicy.send_message,
    ).toEqual({
      access: 'off',
    });
  });

  it('byCli keeps known kinds only', () => {
    expect(
      coerceSettings({
        mcpToolPolicyByCli: {
          codex: { open_terminal: { access: 'ask' } },
          fake: { open_file: { access: 'off' } },
          bogus: { open_file: { access: 'off' } },
        },
      }).mcpToolPolicyByCli,
    ).toEqual({ codex: { open_terminal: { access: 'ask' } } });
  });

  it('round-trip keeps a CLI layer', () => {
    const s = coerceSettings({
      mcpToolPolicy: { open_file: { access: 'off' } },
      mcpToolPolicyByCli: { claude: { open_session: { access: 'on', when: 'always' } } },
    });
    const r = restoreSettings(serializeSettings(s));
    expect(r.mcpToolPolicyByCli).toEqual({
      claude: { open_session: { access: 'on', when: 'always' } },
    });
    expect(r.mcpToolPolicy.open_file).toEqual({ access: 'off', when: 'viewing' });
  });
});

describe('coerceSettings — agent tree compatibility', () => {
  it('keeps every legacy card field and sort value rather than resetting it', () => {
    for (const cardTitle of [
      'name',
      'live',
      'agent',
      'folder',
      'path',
      'worktree',
      'time',
      'active',
    ])
      expect(coerce({ cardTitle }).cardTitle).toBe(cardTitle);
    for (const sessionSort of ['manual', 'name', 'recent', 'active', 'status', 'project'])
      expect(coerce({ sessionSort }).sessionSort).toBe(sessionSort);
  });

  it('a bad remembered view falls back without touching the open state', () => {
    const r = coerce({ rightPaneTab: 'tabs', explorerCollapsed: true });
    expect(r.rightPaneTab).toBe(DEFAULT_SETTINGS.rightPaneTab);
    expect(r.explorerCollapsed).toBe(true);
  });
});

describe('coerceSettings — sidebar panel views', () => {
  it('default to the unchanged sidebar', () => {
    const r = coerce({});
    expect(r.sidebarAgentsView).toEqual({
      sort: 'recent',
      group: 'status',
      runningOnly: false,
      needsYou: false,
      kinds: [],
      machines: [],
    });
    expect(r.sidebarSpacesView).toEqual({ sort: 'manual', hideEmpty: false });
    expect(r.sidebarLinksView).toEqual({ sort: 'online', show: 'everyone' });
  });

  it('restores a saved Agents view from before machine filters', () => {
    const sidebarAgentsView = {
      sort: 'created',
      group: 'space',
      runningOnly: true,
      needsYou: true,
      kinds: ['codex'],
    };
    expect(
      restoreSettings(JSON.stringify({ version: 1, settings: { sidebarAgentsView } }))
        .sidebarAgentsView,
    ).toEqual({
      ...sidebarAgentsView,
      machines: [],
    });
  });

  it('survive a restart: serialize then restore', () => {
    const blob = serializeSettings({
      ...DEFAULT_SETTINGS,
      sidebarAgentsView: {
        sort: 'name',
        group: 'type',
        runningOnly: true,
        needsYou: false,
        kinds: ['claude', 'cursor'],
        machines: ['m-00000002', 'local'],
      },
      sidebarSpacesView: { sort: 'recent', hideEmpty: true },
      sidebarLinksView: { sort: 'name', show: 'machines' },
    });
    expect(restoreSettings(blob)).toMatchObject({
      sidebarAgentsView: {
        sort: 'name',
        group: 'type',
        runningOnly: true,
        kinds: ['claude', 'cursor'],
        machines: ['local', 'm-00000002'],
      },
      sidebarSpacesView: { sort: 'recent', hideEmpty: true },
      sidebarLinksView: { sort: 'name', show: 'machines' },
    });
  });

  it('a malformed stored view falls back field by field', () => {
    const r = coerce({
      sidebarAgentsView: { sort: 3, group: 'space' },
      sidebarSpacesView: 'x',
      sidebarLinksView: { sort: null, show: 'people' },
      machinesUi: true,
    });
    expect(r.sidebarAgentsView).toMatchObject({ sort: 'recent', group: 'space' });
    expect(r.sidebarSpacesView).toEqual(DEFAULT_SETTINGS.sidebarSpacesView);
    expect(r.sidebarLinksView).toEqual({ sort: 'online', show: 'people' });
    expect(r).not.toHaveProperty('machinesUi');
  });
});

describe('network settings', () => {
  it('defaults to auto bind on 47391 with the host name', () => {
    const s = coerceSettings({});
    expect([s.networkBindHost, s.networkPort, s.networkSelfName]).toEqual(['auto', 47391, '']);
  });
  it('clamps the port, trims names and never stores an empty bind host', () => {
    const s = coerceSettings({
      networkBindHost: '   ',
      networkPort: 70000,
      networkSelfName: `  ${'x'.repeat(80)} `,
    });
    expect(s.networkBindHost).toBe('auto');
    expect(s.networkPort).toBe(65535);
    expect(s.networkSelfName).toHaveLength(64);
    expect(coerceSettings({ networkPort: 0, networkBindHost: '127.0.0.1' })).toMatchObject({
      networkPort: 0,
      networkBindHost: '127.0.0.1',
    });
  });
});
