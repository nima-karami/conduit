import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, THEME_DEFAULTS } from '../../src/settings';
import { coupleThemeDefaults, THEMES } from '../../webview/themes';
import {
  blockCount,
  CSS,
  channels,
  contrast,
  over,
  resolve,
  theme,
  tokensFor,
} from './theme-color';

/**
 * The token contract's own instruction: "Add a contrast test. A 12-token x 9-theme matrix is
 * exactly where a hand-checked palette rots." Every --syn-* / --code-* / --diff-* FOREGROUND is
 * measured against the theme's own code surface (--code-base), which is ink in all three themes.
 *
 * Three ratios are deliberately below 4.5:1 and signed off in the design language, so they are
 * asserted AT their published value rather than skipped — a regression still fails, a re-tune
 * still has to be a deliberate edit. See docs/design-handoff/revamp/spec/Conduit Token Contract.txt
 * ("These are the Design Language's own values and are signed off as-is").
 */

/**
 * The terminal surface. Aero re-scopes the page tiers to ink inside it, and a custom property
 * resolves where it is DECLARED — so anything painted over a terminal has to be measured with
 * this block layered on, not against :root. Without it a bar token can read 4.5:1 in the test
 * and under 3:1 on screen.
 */
const AERO_TERM = tokensFor(
  ':root[data-theme="aero"] :is(.termwrap, .webhost, .inkbox, .markdown pre, .markdown code)',
);

/** The tiers in scope for something rendered inside `.termwrap` on `id`. */
function terminalScope(id: string): Record<string, string> {
  return id === 'aero' ? { ...theme(id), ...AERO_TERM } : theme(id);
}

/**
 * The scope a token's VALUE is computed in, which is where it is declared — not where it is read.
 * `--timer-armed: var(--accent)` stated on `:root` resolves against `:root`'s accent and inherits
 * that computed colour into `.termwrap`; only a restatement inside the terminal block picks up the
 * ink tiers. Modelling the declaration site is what makes this test able to fail.
 */
function declaringScope(id: string, token: string): Record<string, string> {
  return id === 'aero' && AERO_TERM[token] ? terminalScope(id) : theme(id);
}

const FOREGROUNDS = [
  '--syn-default',
  '--syn-comment',
  '--syn-keyword',
  '--syn-string',
  '--syn-number',
  '--syn-type',
  '--syn-title',
  '--syn-built_in',
  '--syn-attr',
  '--syn-literal',
  '--syn-meta',
  '--syn-tag',
  '--syn-error',
  '--syn-warn',
  '--code-line-number',
  '--code-cursor',
  '--diff-marker',
  '--diff-gutter-num',
];

/**
 * The signed-off muted tier, per theme: the comment/gutter/meta grey. The contract quotes it
 * on ink at 3.58:1 (Aero), 3.91:1 (Aero Dark) and 4.72:1 (Neon), and says explicitly not to
 * fix it or dim it further — "the gutter is the wrong place to save contrast".
 */
const MUTED: Record<string, { value: string; ratio: number }> = {
  aero: { value: '#6f748a', ratio: 3.58 },
  'aero-dark': { value: '#6f748a', ratio: 3.91 },
  neon: { value: '#7a71b8', ratio: 4.72 },
};

describe('theme token contrast on the code surface', () => {
  for (const { id } of THEMES) {
    const tokens = theme(id);
    const surface = resolve(tokens, '--code-base');
    const muted = MUTED[id];

    it(`${id}: the muted comment/gutter tier holds its signed-off ratio`, () => {
      expect(contrast(muted.value, surface)).toBeCloseTo(muted.ratio, 1);
    });

    it(`${id}: --note-accent is declared and reads on ${surface}`, () => {
      expect(contrast(resolve(tokens, '--note-accent'), surface)).toBeGreaterThanOrEqual(3);
    });

    for (const token of FOREGROUNDS) {
      it(`${id}: ${token} reads on ${surface}`, () => {
        const value = resolve(tokens, token);
        if (value === muted.value) {
          expect(contrast(value, surface)).toBeCloseTo(muted.ratio, 1);
          return;
        }
        expect(contrast(value, surface)).toBeGreaterThanOrEqual(4.5);
      });
    }
  }

  // Tuned per theme against that theme's own ink (spec 2026-10-08-language-support §11), so each
  // block that states --syn-default states these too rather than inheriting :root's.
  it('log level colours are stated in every block that states --syn-default', () => {
    for (const sel of [':root', ':root[data-theme="aero"]', ':root[data-theme="neon"]']) {
      const tokens = tokensFor(sel);
      expect(tokens['--syn-default'], sel).toBeTruthy();
      expect(tokens['--syn-error'], `${sel} --syn-error`).toBeTruthy();
      expect(tokens['--syn-warn'], `${sel} --syn-warn`).toBeTruthy();
    }
  });

  // The contract publishes --syn-keyword's ratio "on the current-line row", not on the base
  // surface — so the row wash is part of the measured palette and gets pinned here too.
  it('aero: --syn-keyword holds its signed-off 4.11:1 on the current-line row', () => {
    const tokens = theme('aero');
    const row = over(resolve(tokens, '--code-line-highlight'), resolve(tokens, '--code-base'));
    expect(contrast(resolve(tokens, '--syn-keyword'), row)).toBeCloseTo(4.11, 1);
  });

  // The third signed-off value: the primary attention button paints --on-accent on --amber.
  it('aero: white on the amber attention fill holds its signed-off 2.62:1', () => {
    const tokens = theme('aero');
    expect(contrast(resolve(tokens, '--on-accent'), resolve(tokens, '--amber'))).toBeCloseTo(
      2.62,
      1,
    );
  });
});

describe('theme registry', () => {
  it('matches the per-theme defaults the host migration seeds from', () => {
    expect(THEMES.map((t) => t.id).sort()).toEqual(Object.keys(THEME_DEFAULTS).sort());
    for (const t of THEMES) {
      expect({ fontUi: t.fontUi, fontMono: t.fontMono }).toEqual({
        fontUi: THEME_DEFAULTS[t.id].fontUi,
        fontMono: THEME_DEFAULTS[t.id].fontMono,
      });
    }
  });

  it('every theme id has a styles.css block, and Aero Dark is :root', () => {
    for (const t of THEMES) {
      if (t.id === 'aero-dark') continue;
      expect(CSS).toContain(`:root[data-theme="${t.id}"] {`);
    }
    expect(CSS).not.toContain(':root[data-theme="aero-dark"] {');
  });

  it("the theme's code surface is the settings default it seeds", () => {
    for (const t of THEMES) {
      expect(resolve(theme(t.id), '--code-base')).toBe(THEME_DEFAULTS[t.id].surfaceColor);
    }
  });

  it('theme blocks own shape and material only, never spacing or size', () => {
    for (const t of THEMES) {
      if (t.id === 'aero-dark') continue;
      const declared = Object.keys(tokensFor(`:root[data-theme="${t.id}"]`));
      expect(declared.filter((n) => n.startsWith('--density-'))).toEqual([]);
    }
    for (const t of THEMES) {
      if (t.id === 'aero-dark') continue;
      const block = CSS.slice(
        CSS.indexOf(`:root[data-theme="${t.id}"] {`),
        CSS.indexOf('\n}', CSS.indexOf(`:root[data-theme="${t.id}"] {`)),
      );
      expect(block).not.toMatch(/^\s{2}(height|padding|gap|font-size):/m);
    }
  });
});

/**
 * Lane A's gutter marks. §11 sets the bar at 3:1 against the gutter, which paints on
 * --code-base; §10 says colour never carries the signal alone, so the shapes are asserted too.
 */
describe('change-marker tokens', () => {
  const CHANGE_TOKENS = ['--change-added', '--change-modified', '--change-deleted'];

  for (const { id } of THEMES) {
    const tokens = theme(id);
    const surface = resolve(tokens, '--code-base');
    for (const token of CHANGE_TOKENS) {
      it(`${id}: ${token} clears 3:1 on ${surface}`, () => {
        expect(contrast(resolve(tokens, token), surface)).toBeGreaterThanOrEqual(3);
      });
    }
  }

  it('distinguishes the three kinds by shape, not colour alone', () => {
    expect(CSS).toMatch(/\.cdec--modified\s*\{[^}]*border-left-style:\s*dashed/);
    expect(CSS).toMatch(/\.cdec--deleted::after\s*\{/);
  });

  it('falls back to system colours under forced colors', () => {
    expect(CSS).toMatch(/@media \(forced-colors: active\)[\s\S]{0,400}\.cdec--added/);
  });

  for (const { id } of THEMES) {
    const tokens = theme(id);
    it(`${id}: the change peek's surface keeps its text legible`, () => {
      // The peek quotes removed lines in the editor's own type, so the code text tier is what
      // has to read on it.
      expect(
        contrast(resolve(tokens, '--syn-default'), resolve(tokens, '--change-peek-bg')),
      ).toBeGreaterThanOrEqual(4.5);
    });
  }

  it('opens the peek without motion where motion is unwelcome', () => {
    expect(CSS).toMatch(
      /@media \(prefers-reduced-motion: reduce\)[\s\S]{0,200}\.changepeek\s*\{[^}]*animation:\s*none/,
    );
  });
});

/** Resolve `color-mix(in srgb, var(--a) N%, var(--b))` for a wash or foreground. */
function resolveMixed(tokens: Record<string, string>, name: string): string {
  const raw = tokens[name];
  if (!raw) throw new Error(`token ${name} is not declared`);
  const mix = /^color-mix\(in srgb,\s*var\((--[\w-]+)\)\s*([\d.]+)%,\s*var\((--[\w-]+)\)\)$/.exec(
    raw,
  );
  if (!mix) return resolve(tokens, name);
  const a = channels(resolve(tokens, mix[1]));
  const b = channels(resolve(tokens, mix[3]));
  const p = Number(mix[2]) / 100;
  const hex = (n: number) => Math.round(n).toString(16).padStart(2, '0');
  return `#${a.map((v, i) => hex(v * p + b[i] * (1 - p))).join('')}`;
}

/**
 * Timed-message tones (spec 2026-08-28-timed-messages §10, §11). The bar paints on --raise, so
 * that is the surface. §10 requires 4.5:1 for the schedule text.
 */
describe('timed-message tokens', () => {
  const TIMER_TOKENS = ['--timer-armed', '--timer-auto', '--timer-late'];

  // The bar lives inside .termwrap, so the tiers it resolves against are that scope's — which
  // on Aero is the ink block, not the page one :root declares.
  for (const { id } of THEMES) {
    const surface = resolve(terminalScope(id), '--raise');
    for (const token of TIMER_TOKENS) {
      it(`${id}: ${token} reads on the bar surface ${surface}`, () => {
        expect(
          contrast(resolveMixed(declaringScope(id, token), token), surface),
        ).toBeGreaterThanOrEqual(4.5);
      });
    }
  }

  it('restates the timer tones inside the terminal scope, where the bar paints', () => {
    // Without this the Aero cases above would silently measure a surface the bar never uses.
    expect(Object.keys(AERO_TERM)).toEqual(
      expect.arrayContaining(['--timer-armed', '--timer-auto', '--timer-late', '--raise']),
    );
  });

  it('keeps the bar in flow so the terminal fits beneath it', () => {
    expect(CSS).toMatch(/\.session-bar\s*\{[^}]*flex:\s*0 0 auto/);
  });

  it('drops the bar animation under BOTH reduced-motion switches', () => {
    expect(CSS).toMatch(/@media \(prefers-reduced-motion: reduce\)[\s\S]{0,400}\.session-bar/);
    expect(CSS).toMatch(/:root\[data-reduce-motion="true"\][^{]*\.session-bar/);
  });

  it('keeps the bar boundary visible under forced colors', () => {
    expect(CSS).toMatch(
      /@media \(forced-colors: active\)[\s\S]{0,400}\.session-bar\s*\{[^}]*border-color:\s*CanvasText/,
    );
  });
});

/**
 * The runtime half of the same rule (blockers Q1): switching theme in the app re-derives every
 * unpinned theme-seeded axis. Without this, `surfaceColor` was seeded once at load and then
 * froze — Aero's ink stayed behind Neon's editor for the rest of the session.
 */
describe('coupleThemeDefaults', () => {
  const neon = THEME_DEFAULTS.neon;

  it('applies the new theme to every unpinned axis', () => {
    const patch = coupleThemeDefaults(DEFAULT_SETTINGS, { theme: 'neon' });
    expect(patch).toMatchObject({
      fontUi: neon.fontUi,
      fontMono: neon.fontMono,
      surfaceColor: neon.surfaceColor,
      iconPack: neon.iconPack,
    });
  });

  it('leaves a pinned axis alone', () => {
    const prev = {
      ...DEFAULT_SETTINGS,
      surfaceColorPinned: true,
      iconPackPinned: true,
      fontUiPinned: true,
    };
    const patch = coupleThemeDefaults(prev, { theme: 'neon' });
    expect(patch.surfaceColor).toBeUndefined();
    expect(patch.iconPack).toBeUndefined();
    expect(patch.fontUi).toBeUndefined();
    expect(patch.fontMono).toBe(neon.fontMono);
  });

  it('pins the axis a control just set', () => {
    expect(coupleThemeDefaults(DEFAULT_SETTINGS, { iconPack: 'none' }).iconPackPinned).toBe(true);
    expect(
      coupleThemeDefaults(DEFAULT_SETTINGS, { surfaceColor: '#112233' }).surfaceColorPinned,
    ).toBe(true);
  });

  it('lets "reset to theme" unpin in the same patch', () => {
    const prev = { ...DEFAULT_SETTINGS, iconPackPinned: true };
    const patch = coupleThemeDefaults(prev, { iconPack: 'colored', iconPackPinned: false });
    expect(patch.iconPackPinned).toBe(false);
  });
});

/**
 * `tokensFor` merges every block a selector is opened in, because `:root` is opened four separate
 * times in styles.css and reading only the first hides whole families of tokens. The merge is
 * only sound while all of them are unconditional — a `:root` inside `@media` applies sometimes,
 * and folding it in would state a value the page may never have.
 */
/**
 * The centre's `.session-stale` block ("Session not running", "Home folder not found", "Can't start")
 * sits inside `.termwrap`, so under Aero it inherits the ink tiers unless it takes the page tiers
 * back. It paints `--surface`, which at :root is the page `--bg` at the surface opacity over the
 * ink panel underneath (mf-live-edits QA F5).
 */
describe('the centre state block', () => {
  // A missing rule reads as the contrast failure it causes, not as a parse error.
  const optional = (sel: string) => (blockCount(sel) > 0 ? tokensFor(sel) : {});
  const STALE_AERO = {
    ...optional(':root[data-theme="aero"] :is(.docpage, .session-stale)'),
    ...optional(':root[data-theme="aero"] .session-stale'),
  };
  const staleScope = (id: string) =>
    id === 'aero' ? { ...terminalScope(id), ...STALE_AERO } : terminalScope(id);
  const hex2 = (n: number) => Math.round(n).toString(16).padStart(2, '0');
  const mix = (fg: string, alpha: number, base: string) => {
    const f = channels(fg);
    const b = channels(base);
    return `#${f.map((c, i) => hex2(c * alpha + b[i] * (1 - alpha))).join('')}`;
  };
  const surface = (tokens: Record<string, string>) => {
    const raw = tokens['--surface'];
    // The default surface opacity (0.82) over the terminal's ink, where the block paints.
    return raw.startsWith('color-mix')
      ? mix(resolve(tokens, '--bg'), 0.82, resolve(tokens, '--code-base'))
      : resolve(tokens, '--surface');
  };

  for (const { id } of THEMES) {
    for (const token of ['--text', '--text-dim']) {
      it(`${id}: ${token} reads at 4.5:1 on the block`, () => {
        const t = staleScope(id);
        expect(contrast(resolve(t, token), surface(t))).toBeGreaterThanOrEqual(4.5);
      });
    }
  }
});

describe('agent status text on the attention row', () => {
  const washToken = '--test-agent-attention-wash';
  for (const { id } of THEMES) {
    it(`${id}: muted status text has 4.5:1 contrast on the attention wash`, () => {
      const tokens = theme(id);
      const foreground = resolveMixed(tokens, '--text-dim-on-attention');
      for (const selector of ['.session--attention', '.session--attention:hover']) {
        const rule = CSS.split(`\n${selector} {\n`)[1]?.split('\n}')[0];
        const wash = rule?.match(/^\s+background:\s*([^;]+);/m)?.[1];
        expect(wash).toBeDefined();
        expect(
          contrast(foreground, resolveMixed({ ...tokens, [washToken]: wash ?? '' }, washToken)),
        ).toBeGreaterThanOrEqual(4.5);
      }
    });
  }
});

describe('release notes floating surfaces', () => {
  const background = (selector: string, tokens: Record<string, string>) => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const body = CSS.match(new RegExp(`^${escaped} \\{([^}]+)\\}`, 'm'))?.[1];
    const value = body?.match(/^\s+background:\s*([^;]+);/m)?.[1];
    if (!value) throw new Error(`No background for ${selector}`);
    return resolve({ ...tokens, '--test-background': value }, '--test-background');
  };

  for (const { id } of THEMES) {
    it(`${id}: notes use the opaque confirm-dialog material with readable version text`, () => {
      const tokens = theme(id);
      const surface = background('.whats-new', tokens);
      expect(surface).toBe(background('.confirm', tokens));
      expect(channels(surface)).toHaveLength(3);
      expect(contrast(resolve(tokens, '--text-dim'), surface)).toBeGreaterThanOrEqual(4.5);
    });

    it(`${id}: the update card and installed toast cover underlying text with opaque surfaces`, () => {
      const tokens = theme(id);
      for (const selector of ['.update-card', '.toast']) {
        const surface = background(selector, tokens);
        expect(channels(surface)).toHaveLength(3);
        expect(contrast(resolve(tokens, '--text'), surface)).toBeGreaterThanOrEqual(4.5);
      }
    });
  }
});

describe('token block discovery', () => {
  it('finds every :root block, and none of them is conditional', () => {
    expect(blockCount(':root')).toBe(4);
    for (const m of CSS.matchAll(/^:root \{/gm)) {
      const before = CSS.slice(0, m.index ?? 0);
      const opens = (before.match(/^@media[^{]*\{/gm) ?? []).length;
      const closes = (before.match(/^\}/gm) ?? []).length;
      expect(opens, 'a :root inside @media must not be merged unconditionally').toBeLessThanOrEqual(
        closes,
      );
    }
  });

  it('merges the later block rather than stopping at the first', () => {
    // --code-alpha lives in the third :root block; --panel in the first.
    const root = tokensFor(':root');
    expect(root).toHaveProperty('--panel');
    expect(root).toHaveProperty('--code-alpha');
  });
});
