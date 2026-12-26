import * as monaco from 'monaco-editor';
import { cssVar } from '../appearance/css-var';
import { themeScheme } from '../appearance/themes';

/** "#rrggbb" + alpha → "#rrggbbaa". Monaco colours accept 8-digit hex; returns the
 *  input unchanged when alpha is opaque or the value isn't a 6-digit hex. */
function withAlpha(hex: string, a: number): string {
  const color = expandHex(hex.trim());
  const m = /^#?([0-9a-f]{6})$/i.exec(color);
  if (!m || a >= 1) return m ? `#${m[1]}` : color;
  const aa = Math.round(Math.max(0, Math.min(1, a)) * 255)
    .toString(16)
    .padStart(2, '0');
  return `#${m[1]}${aa}`;
}

function expandHex(value: string): string {
  return /^#[0-9a-f]{3,4}$/i.test(value)
    ? value.replace(/[0-9a-f]/gi, (digit) => digit.repeat(2))
    : value;
}

/** Monaco parses theme colours as hex only, but the contract states the washes
 *  (--code-selection, --diff-add, --diff-remove) as rgba(). Converts either form to
 *  hex; returns the fallback when the value is neither. */
function toHex(css: string, fallback: string): string {
  const v = expandHex(css.trim());
  if (/^#(?:[0-9a-f]{6}|[0-9a-f]{8})$/i.test(v)) return v;
  const m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+))?\s*\)$/i.exec(v);
  if (!m) return fallback;
  const hex = (n: string) =>
    Math.round(Math.max(0, Math.min(255, Number(n))))
      .toString(16)
      .padStart(2, '0');
  const a = m[4] === undefined ? 1 : Number(m[4]);
  const alpha = a >= 1 ? '' : hex(String(Math.round(a * 255)));
  return `#${hex(m[1])}${hex(m[2])}${hex(m[3])}${alpha}`;
}

/** Monaco measures glyphs from a literal family name, so it cannot take the CSS var itself. */
export function codeFontFamily(): string {
  return cssVar(
    getComputedStyle(document.documentElement),
    '--font-mono',
    'ui-monospace, monospace',
  );
}

/**
 * Register a theme matching the app palette. Re-defines on each call, so a theme switch
 * needs no extra plumbing — the callers just re-run it — and the editor background follows
 * the user's code-block colour + opacity (wishlist C3); when opacity < 1 the canvas paints
 * translucent so the backdrop shows through.
 *
 * The token colours come from the live `--syn-*` / `--code-*` CSS vars (per-theme since the
 * revamp, see the token contract) rather than a second hardcoded palette here. The base follows
 * the theme's scheme.
 *
 * Pass `code` (settings values) for a live re-apply so the theme uses the new values
 * directly and never lags a render behind the CSS vars; without it they're read from
 * the live `--code-bg` / `--code-alpha` CSS vars (same pattern as xterm-theme.ts).
 */
export function ensureTheme(code?: { surfaceColor: string; codeOpacity: number }): string {
  const cs = getComputedStyle(document.documentElement);
  const base = cssVar(cs, '--code-base', '#15161b');
  let codeBg: string;
  let alpha: number;
  if (code) {
    codeBg = code.surfaceColor;
    alpha = code.codeOpacity;
  } else {
    codeBg = cssVar(cs, '--code-bg', base);
    const raw = Number(cssVar(cs, '--code-alpha', '1'));
    alpha = Number.isFinite(raw) ? raw : 1;
  }
  const bg = withAlpha(codeBg, alpha);
  // Rule foregrounds are hex WITHOUT the leading '#'.
  const syn = (name: string, fallback: string) =>
    toHex(cssVar(cs, name, fallback), fallback).replace('#', '');
  const col = (name: string, fallback: string) => toHex(cssVar(cs, name, fallback), fallback);
  monaco.editor.defineTheme('agentdeck', {
    base: themeScheme() === 'light' ? 'vs' : 'vs-dark',
    inherit: true,
    rules: [
      { token: 'comment', foreground: syn('--syn-comment', '#6f748a'), fontStyle: 'italic' },
      { token: 'keyword', foreground: syn('--syn-keyword', '#a56be8') },
      { token: 'string', foreground: syn('--syn-string', '#7fd6a4') },
      { token: 'number', foreground: syn('--syn-number', '#e0a86a') },
      { token: 'type', foreground: syn('--syn-type', '#9db4f0') },
      { token: 'log-error', foreground: syn('--syn-error', '#f2837b') },
      { token: 'log-warn', foreground: syn('--syn-warn', '#e8c46a') },
      { token: 'log-info', foreground: syn('--syn-type', '#9db4f0') },
      // Muted and upright: a timestamp on every line must not compete with the level beside it.
      { token: 'log-time', foreground: syn('--syn-comment', '#6f748a'), fontStyle: '' },
      // Level words keep their weight and slant: DEBUG/TRACE are words, not comments
      // (spec 2026-10-08-language-support §10).
      { token: 'comment.log', foreground: syn('--syn-comment', '#6f748a'), fontStyle: '' },
    ],
    colors: {
      'editor.background': bg,
      'editor.foreground': col('--syn-default', '#e7e9f0'),
      'editorLineNumber.foreground': col('--code-line-number', '#6f748a'),
      'editor.selectionBackground': col('--code-selection', '#9db4f029'),
      'editorCursor.foreground': col('--code-cursor', '#9db4f0'),
      'editorGutter.background': bg,
      'editor.lineHighlightBackground': col('--code-line-highlight', '#ffffff0a'),
      // Fully transparent: the frames wash the current-line row, and Monaco's default for
      // a rendered line highlight is the outline box we don't want.
      'editor.lineHighlightBorder': '#00000000',
      // A diff pane has NO +/- glyph, so the wash is the only signal and it gets its own,
      // stronger tokens rather than the Review row's — which is why the split diff read as a
      // near-invisible tint (spec 2026-08-31-review-fidelity §0.1, §6).
      // Non-opaque by monaco's own contract: an opaque line background hides selection, find
      // matches and the current-line highlight.
      'diffEditor.insertedLineBackground': col('--diff-editor-add', '#5fbe8638'),
      'diffEditor.removedLineBackground': col('--diff-editor-remove', '#e0645a4a'),
      'diffEditorGutter.insertedLineBackground': col('--diff-editor-add', '#5fbe8638'),
      'diffEditorGutter.removedLineBackground': col('--diff-editor-remove', '#e0645a4a'),
      // The intra-line signal Review gets from .rline__word — but its OWN token, not the row's:
      // the two sit on different washes, so one alpha cannot clear the row's 1.70 floor and stop
      // at the line's 1.5. Overshooting here is paid for by the syntax token underneath.
      'diffEditor.insertedTextBackground': col('--diff-editor-word-add', '#5fbe863b'),
      'diffEditor.removedTextBackground': col('--diff-editor-word-remove', '#e0645a52'),
      // Unset, Monaco derives the diff ruler from those line washes — a faint tint on a faint
      // tint. Pinned to the SAME tokens the plain editor's ruler marks use (AC-T5.5).
      'diffEditorOverview.insertedForeground': col('--change-added', '#5fbe86'),
      'diffEditorOverview.removedForeground': col('--change-deleted', '#e0645a'),
      // Peek Definition / Find All References render inside Monaco's own widgets. Without
      // these they fall back to stock vs-dark and read as a foreign panel dropped into the
      // app — most visibly on a light theme. Mapped onto the app's surface/line/text tokens.
      // Deliberately the EDITOR-scoped tokens (--code-*) rather than the app's interaction
      // ones: --state-sel-bg and friends resolve to color-mix(), which computes to a form
      // toHex can't read, so every one of them would silently fall back.
      'editorWidget.background': col('--raise', '#1c1d24'),
      // A WIDGET's text sits on --raise, so it takes the app's --text. --syn-default is the
      // code palette, which need not read on --raise — that once made the find widget's "1 of N" was invisible.
      'editorWidget.foreground': col('--text', '#e7e9f0'),
      'editorWidget.border': col('--border', '#2a2c36'),
      // The find widget's chrome (spec 2026-08-31-review-fidelity §5). Unset, every one of
      // these falls back to stock VS Code — a #3c3c3c field, a #007fd4 focus edge and a
      // #f48771 no-results count inside an app-coloured box. Monaco's hover rule carries
      // !important, so toolbar.hoverBackground is the ONLY way to reach the icon buttons.
      focusBorder: col('--accent', '#8b95f0'),
      // InputBox writes this inline on the element that fills the field, which would paint over
      // the focus ring the app puts on the field's OUTER box. Transparent instead — the same
      // shape as .searchbox and .term-find__input, whose fields are a hairline and no fill.
      'input.background': '#00000000',
      'input.border': col('--border-2', '#ffffff1f'),
      'input.foreground': col('--text', '#e7e9f0'),
      'input.placeholderForeground': col('--text-faint', '#6d7385'),
      'inputOption.activeBackground': col('--accent-soft', '#8b95f026'),
      'inputOption.activeBorder': col('--accent', '#8b95f0'),
      'inputOption.activeForeground': col('--text', '#e7e9f0'),
      errorForeground: col('--danger', '#e0726f'),
      'toolbar.hoverBackground': col('--state-hover-bg', '#ffffff0f'),
      'peekViewTitle.background': col('--raise', '#1c1d24'),
      'peekViewTitleLabel.foreground': col('--syn-default', '#e7e9f0'),
      'peekViewTitleDescription.foreground': col('--code-line-number', '#6f748a'),
      'peekViewEditor.background': bg,
      'peekViewResult.background': col('--raise', '#1c1d24'),
      'peekViewResult.lineForeground': col('--syn-default', '#e7e9f0'),
      'peekViewResult.fileForeground': col('--code-line-number', '#6f748a'),
      'peekViewResult.selectionBackground': col('--code-selection', '#9db4f029'),
      'peekViewResult.selectionForeground': col('--syn-default', '#e7e9f0'),
      'peekViewResult.matchHighlightBackground': col('--code-selection', '#9db4f029'),
      'peekViewEditor.matchHighlightBackground': col('--code-selection', '#9db4f029'),
      'peekView.border': col('--border-2', '#ffffff38'),
      // Hover, suggest and parameter hints float over the app, so they take its floating surface.
      'editorHoverWidget.background': col('--raise', '#1c1d24'),
      'editorHoverWidget.foreground': col('--text', '#e7e9f0'),
      'editorHoverWidget.border': col('--border-2', '#ffffff38'),
      'editorSuggestWidget.background': col('--raise', '#1c1d24'),
      'editorSuggestWidget.foreground': col('--text', '#e7e9f0'),
      'editorSuggestWidget.border': col('--border-2', '#ffffff38'),
      'editorSuggestWidget.selectedBackground': col('--accent-soft', '#8b95f02b'),
      'editorSuggestWidget.selectedForeground': col('--text', '#e7e9f0'),
      'editorSuggestWidget.highlightForeground': col('--accent', '#8b95f0'),
      'widget.shadow': '#00000080',
      'scrollbar.shadow': '#00000000',
      'scrollbarSlider.background': col('--scrollbar-thumb', '#ffffff1a'),
      'scrollbarSlider.hoverBackground': col('--scrollbar-thumb-hover', '#ffffff38'),
      'scrollbarSlider.activeBackground': col('--scrollbar-thumb-hover', '#ffffff38'),
      'editorOverviewRuler.border': '#00000000',
      'editorStickyScroll.background': toHex(codeBg, '#060608'),
      'minimap.background': bg,
      // The multi-result picker and the quick-open list are the same widget family.
      'list.hoverBackground': col('--code-line-highlight', '#ffffff0a'),
      'list.focusBackground': col('--accent-soft', '#8b95f02b'),
      'list.activeSelectionBackground': col('--accent-soft', '#8b95f02b'),
      'list.activeSelectionForeground': col('--syn-default', '#e7e9f0'),
      'list.inactiveSelectionBackground': col('--code-line-highlight', '#ffffff0a'),
    },
  });
  return 'agentdeck';
}
