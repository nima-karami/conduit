import type { JSX as ReactJSX } from 'react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { readStyles } from '../../test/helpers/styles';
import { theme } from '../../test/helpers/theme-color';
import { THEMES } from '../workspace/themes/registry';
import type { SessionIconKind } from '../workspace/types';
import { type FileIconKind, fileIconKind } from './files/file-icon';
import { FileTypeIcon } from './files/file-icons';
import * as ICON_EXPORTS from './icons';
import { CHROME_ICONS, everyIcon, SessionGlyph } from './icons';

/**
 * The chrome icon set is theme-coupled through CSS, not through per-theme components: the
 * stroke shape comes off `.icon`.
 * That only holds if the class hook, the tokens and the variant names stay in step — the three
 * things this file pins. A variant keyed to a glyph that does not exist would otherwise fall
 * back silently and look identical to a working one.
 */

const CSS = readStyles();
const DRAWN = /<(path|rect|circle|ellipse|polyline|polygon|line)\b/;

const markup = (Icon: (p: { size?: number }) => ReactJSX.Element) =>
  renderToStaticMarkup(createElement(Icon, { size: 16 }));

describe('chrome icon set', () => {
  it('has glyphs', () => {
    expect(Object.keys(CHROME_ICONS).length).toBeGreaterThan(30);
  });

  for (const [name, Icon] of Object.entries(CHROME_ICONS)) {
    it(`${name}: carries the .icon hook and draws in every theme`, () => {
      const html = markup(Icon);
      expect(html).toMatch(/<svg[^>]*class="icon\b/);
      expect(html).toMatch(DRAWN);
    });

    it(`${name}: leaves stroke shape to CSS`, () => {
      // A presentation attribute here would win against nothing — but it survives into the
      // markup and the next reader copies it, so the theme silently stops reaching that glyph.
      expect(markup(Icon)).not.toMatch(/stroke-(width|linecap|linejoin)=/);
    });
  }

  it('is the whole chrome tier — no glyph renders outside the registry', () => {
    const registered = new Set(Object.values(CHROME_ICONS));
    for (const [name, exported] of Object.entries(ICON_EXPORTS)) {
      if (typeof exported !== 'function' || !name.startsWith('Icon')) continue;
      expect(registered.has(exported as (p: { size?: number }) => ReactJSX.Element)).toBe(true);
    }
  });
});

describe('chrome icon tokens', () => {
  const iconRule = /\n\.icon:where\(svg\) \{([^}]*)\}/.exec(CSS)?.[1] ?? '';

  it('reads its stroke shape off the theme', () => {
    expect(iconRule).toMatch(/stroke-width: var\(--icon-stroke\)/);
    expect(iconRule).toMatch(/stroke-linecap: var\(--icon-cap\)/);
    expect(iconRule).toMatch(/stroke-linejoin: var\(--icon-join\)/);
  });

  it('every theme resolves the stroke tokens', () => {
    for (const { id } of THEMES) {
      for (const token of ['--icon-stroke', '--icon-cap', '--icon-join']) {
        expect(theme(id), id).toHaveProperty(token);
      }
    }
  });
});

/**
 * The content tier is sharpened by CSS alone, because the family is a persisted contract:
 * `iconOverride` writes Lucide names into sessions.json (packages/workspace/sessions/session-icon.ts), so swapping a
 * component would break every saved icon. Both halves need pinning — the names, and the
 * `.lucide` class the CSS hooks onto, which comes from lucide-react and not from us.
 *
 * Keyed by kind, so a new FileIconKind fails typecheck until it names its glyph here. The
 * class is not the import name: lucide-react's `*2` exports are aliases onto renamed glyphs.
 */
const CONTENT_GLYPHS: Record<FileIconKind, { file: string; lucide: string }> = {
  code: { file: 'app.ts', lucide: 'lucide-file-code-corner' },
  json: { file: 'package.json', lucide: 'lucide-file-braces-corner' },
  markdown: { file: 'README.md', lucide: 'lucide-file-text' },
  style: { file: 'theme.scss', lucide: 'lucide-palette' },
  web: { file: 'index.html', lucide: 'lucide-code-xml' },
  image: { file: 'logo.png', lucide: 'lucide-file-image' },
  shell: { file: 'run.sh', lucide: 'lucide-square-terminal' },
  config: { file: '.gitignore', lucide: 'lucide-settings-2' },
  doc: { file: 'notes.txt', lucide: 'lucide-file-text' },
  lock: { file: 'yarn.lock', lucide: 'lucide-file-lock' },
  generic: { file: 'mystery.qwerty', lucide: 'lucide-file' },
};

describe('content icon tier', () => {
  for (const [kind, { file, lucide }] of Object.entries(CONTENT_GLYPHS)) {
    it(`${kind}: still renders ${lucide}, carrying the .lucide hook`, () => {
      expect(fileIconKind(file)).toBe(kind);
      const html = renderToStaticMarkup(
        createElement(FileTypeIcon, { name: file, pack: 'minimal', size: 13 }),
      );
      expect(html).toMatch(/<svg[^>]*class="[^"]*\blucide\b/);
      expect(html).toContain(lucide);
    });
  }

  it('a persisted session icon name resolves to the same Lucide glyph', async () => {
    await everyIcon.load();
    const html = renderToStaticMarkup(
      createElement(SessionGlyph, { icon: { type: 'lucide', name: 'rocket' }, size: 15 }),
    );
    expect(html).toContain('lucide-rocket');
  });
});

describe('session identity marks', () => {
  it("SessionGlyph renders the agent mark for kind 'agent'", () => {
    const html = renderToStaticMarkup(
      createElement(SessionGlyph, { icon: { type: 'kind', kind: 'agent' }, size: 15 }),
    );
    expect(html).toContain('agent-mark--agent');
    expect(html).toContain('cx="9.5"');
    expect(html).toContain('cx="14.5"');
    expect(html).toContain('viewBox="0 0 24 24"');
  });

  it('two Gemini marks rendered together have different gradient ids', () => {
    const html = renderToStaticMarkup(
      createElement('div', null, [
        createElement(SessionGlyph, { key: 'a', icon: { type: 'kind', kind: 'gemini' } }),
        createElement(SessionGlyph, { key: 'b', icon: { type: 'kind', kind: 'gemini' } }),
      ]),
    );
    const ids = [...html.matchAll(/linearGradient id="([^"]+)"/g)].map((m) => m[1]);
    expect(ids).toHaveLength(2);
    expect(ids[0]).not.toBe(ids[1]);
  });
});

it('legacy appIcon literals stay valid kinds and every kind has a glyph', () => {
  const kinds: SessionIconKind[] = [
    'claude',
    'powershell',
    'terminal',
    'codex',
    'opencode',
    'cursor',
    'gemini',
    'agent',
  ];
  for (const kind of kinds) {
    const html = renderToStaticMarkup(
      createElement(SessionGlyph, { icon: { type: 'kind', kind } }),
    );
    expect(html, kind).toMatch(/<svg/);
  }
});
