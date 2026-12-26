import { describe, expect, it } from 'vitest';
import {
  blockCount,
  CSS,
  channels,
  contrast,
  over,
  resolve,
  theme,
  tokensFor,
  VARIANTS,
} from '../../../test/helpers/theme-color';
import { DEFAULT_SETTINGS } from '../../workspace/settings';
import { DEFAULT_THEME, THEMES } from '../../workspace/themes/registry';
import { coupleThemeDefaults, MONO_FONTS, UI_FONTS } from './themes';

/**
 * The token contract's own instruction: "Add a contrast test. A 12-token x 9-theme matrix is
 * exactly where a hand-checked palette rots." Every --syn-* / --code-* / --diff-* FOREGROUND is
 * measured against the theme's own code surface (--code-base), in every choice of its options.
 */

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

describe('theme token contrast on the code surface', () => {
  for (const { name, tokens } of VARIANTS) {
    const surface = resolve(tokens, '--code-base');

    it(`${name}: --note-accent is declared and reads on ${surface}`, () => {
      expect(contrast(resolve(tokens, '--note-accent'), surface)).toBeGreaterThanOrEqual(3);
    });

    for (const token of FOREGROUNDS) {
      it(`${name}: ${token} reads on ${surface}`, () => {
        expect(contrast(resolve(tokens, token), surface)).toBeGreaterThanOrEqual(4.5);
      });
    }

    it(`${name}: --syn-keyword reads on the current-line row`, () => {
      const row = over(resolve(tokens, '--code-line-highlight'), surface);
      expect(contrast(resolve(tokens, '--syn-keyword'), row)).toBeGreaterThanOrEqual(4.5);
    });
  }
});

describe('text and controls on the app surfaces', () => {
  for (const { name, tokens } of VARIANTS) {
    for (const surface of ['--bg', '--panel', '--raise']) {
      it(`${name}: text reads on ${surface}`, () => {
        const on = resolve(tokens, surface);
        for (const token of ['--text', '--text-dim', '--accent', '--green', '--red', '--amber']) {
          expect(contrast(resolve(tokens, token), on), token).toBeGreaterThanOrEqual(4.5);
        }
        // Large text and icons.
        for (const token of ['--text-faint', '--blue']) {
          expect(contrast(resolve(tokens, token), on), token).toBeGreaterThanOrEqual(3);
        }
      });
    }
    it(`${name}: the label on a primary fill reads`, () => {
      expect(
        contrast(resolve(tokens, '--on-accent'), resolve(tokens, '--accent-fill')),
      ).toBeGreaterThanOrEqual(4.5);
    });
  }

  // Density owns spacing and size.
  it('theme blocks own colour, shape and material only', () => {
    const blocks = [...CSS.matchAll(/^:root[^{\n]*\{([^}]*--accent-fill[^}]*)\}/gm)];
    expect(blocks.length).toBeGreaterThan(0);
    for (const [, block] of blocks) {
      expect(block).not.toMatch(/--density-|^\s{2}(height|padding|gap|font-size):/m);
    }
  });
});

describe('log level colours', () => {
  // Tuned per theme against that theme's own ink (spec 2026-10-08-language-support §11), so each
  // block that states --syn-default states these too rather than inheriting :root's.
  it('log level colours are stated in every block that states --syn-default', () => {
    for (const sel of [
      ':root',
      ...THEMES.filter((t) => t.id !== DEFAULT_THEME).map((t) => `:root[data-theme="${t.id}"]`),
    ]) {
      const tokens = tokensFor(sel);
      expect(tokens['--syn-default'], sel).toBeTruthy();
      expect(tokens['--syn-error'], `${sel} --syn-error`).toBeTruthy();
      expect(tokens['--syn-warn'], `${sel} --syn-warn`).toBeTruthy();
    }
  });
});

describe('theme registry', () => {
  it('the default theme is :root and every other has its own block', () => {
    for (const t of THEMES) {
      if (t.id === DEFAULT_THEME) continue;
      expect(CSS).toContain(`:root[data-theme="${t.id}"] {`);
    }
  });

  it('states the same facts as the stylesheet', () => {
    for (const t of THEMES) {
      const tokens = theme(t.id);
      expect(resolve(tokens, '--code-base'), t.id).toBe(t.surfaceColor);
      expect(resolve(tokens, '--bg'), t.id).toBe(t.ground);
      expect(tokens['--win-pad'], t.id).toBe(`${t.windowPad}px`);
      for (const [font, list, token] of [
        [t.fontUi, UI_FONTS, '--font-ui'],
        [t.fontMono, MONO_FONTS, '--font-mono'],
      ] as const) {
        const family = list
          .find((f) => f.id === font)
          ?.stack.split(',')[0]
          .replaceAll("'", '');
        expect(tokens[token].split(',')[0].replaceAll('"', ''), `${t.id} ${token}`).toBe(family);
      }
    }
  });

  it('paints each choice of an option in the colour its swatch shows', () => {
    for (const t of THEMES) {
      for (const option of t.options) {
        for (const choice of option.choices) {
          const tokens = theme(t.id, { [option.id]: choice.id });
          expect(resolve(tokens, '--accent-fill'), choice.id).toBe(choice.swatch);
        }
      }
    }
  });
});

/**
 * Lane A's gutter marks. §11 sets the bar at 3:1 against the gutter, which paints on
 * --code-base; §10 says colour never carries the signal alone, so the shapes are asserted too.
 */
describe('change-marker tokens', () => {
  const CHANGE_TOKENS = ['--change-added', '--change-modified', '--change-deleted'];

  for (const { name, tokens } of VARIANTS) {
    const surface = resolve(tokens, '--code-base');
    for (const token of CHANGE_TOKENS) {
      it(`${name}: ${token} clears 3:1 on ${surface}`, () => {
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

  for (const { name, tokens } of VARIANTS) {
    it(`${name}: the change peek's surface keeps its text legible`, () => {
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

  for (const { name, tokens } of VARIANTS) {
    const surface = resolve(tokens, '--raise');
    for (const token of TIMER_TOKENS) {
      it(`${name}: ${token} reads on the bar surface ${surface}`, () => {
        expect(contrast(resolveMixed(tokens, token), surface)).toBeGreaterThanOrEqual(4.5);
      });
    }
  }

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
 * froze under the next theme's editor.
 */
describe('coupleThemeDefaults', () => {
  const [only] = THEMES;

  it('applies the new theme to every unpinned axis', () => {
    const patch = coupleThemeDefaults(DEFAULT_SETTINGS, { theme: only.id });
    expect(patch).toMatchObject({
      fontUi: only.fontUi,
      fontMono: only.fontMono,
      surfaceColor: only.surfaceColor,
      iconPack: only.iconPack,
    });
  });

  it('leaves a pinned axis alone', () => {
    const prev = {
      ...DEFAULT_SETTINGS,
      surfaceColorPinned: true,
      iconPackPinned: true,
      fontUiPinned: true,
    };
    const patch = coupleThemeDefaults(prev, { theme: only.id });
    expect(patch.surfaceColor).toBeUndefined();
    expect(patch.iconPack).toBeUndefined();
    expect(patch.fontUi).toBeUndefined();
    expect(patch.fontMono).toBe(only.fontMono);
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
describe('agent status text on the attention row', () => {
  const washToken = '--test-agent-attention-wash';
  for (const { name, tokens: themed } of VARIANTS) {
    it(`${name}: muted status text has 4.5:1 contrast on the attention wash`, () => {
      const tokens = themed;
      const foreground = resolveMixed(tokens, '--text-dim-on-attention');
      for (const selector of ['.session--attention', '.session--attention:hover']) {
        const rule = CSS.split(`\n${selector} {\n`)[1]?.split('\n}')[0];
        // The wash is see-through and lies on the pane, so over the pane is what the eye gets.
        const wash = rule
          ?.match(/^\s+--row-wash:\s*([^;]+);/m)?.[1]
          ?.replace('transparent', 'var(--panel)');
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

  for (const { name, tokens: themed } of VARIANTS) {
    it(`${name}: notes use the opaque confirm-dialog material with readable version text`, () => {
      const tokens = themed;
      const surface = background('.whats-new', tokens);
      expect(surface).toBe(background('.confirm', tokens));
      expect(channels(surface)).toHaveLength(3);
      expect(contrast(resolve(tokens, '--text-dim'), surface)).toBeGreaterThanOrEqual(4.5);
    });

    it(`${name}: the update card and installed toast cover underlying text with opaque surfaces`, () => {
      const tokens = themed;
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
    expect(blockCount(':root')).toBe(6);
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
    // --panel lives in the default theme's :root block; --code-alpha in a later one.
    const root = tokensFor(':root');
    expect(root).toHaveProperty('--panel');
    expect(root).toHaveProperty('--code-alpha');
  });
});

describe('compact Editor chrome over an ink terminal', () => {
  const chrome = tokensFor('.shell[data-phone]');
  for (const { name, tokens: themed } of VARIANTS) {
    it(`${name}: phone composer text meets its contrast target`, () => {
      const t = { ...themed, ...chrome };
      const surface = resolve(t, '--phone-chrome-surface');
      const raised = resolve(t, '--phone-chrome-control');
      expect(contrast(resolve(t, '--phone-chrome-text'), surface)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(resolve(t, '--phone-chrome-text'), raised)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(resolve(t, '--phone-chrome-muted'), raised)).toBeGreaterThanOrEqual(4.5);
      expect(
        contrast(resolve(t, '--phone-chrome-on-accent'), resolve(t, '--phone-chrome-accent')),
      ).toBeGreaterThanOrEqual(4.5);
      expect(contrast(resolve(t, '--phone-chrome-accent'), surface)).toBeGreaterThanOrEqual(3);
    });
  }
});
