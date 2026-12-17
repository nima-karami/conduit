import { editor } from 'monaco-editor';
import { afterEach, expect, it, vi } from 'vitest';
import { ensureTheme } from '../../webview/monaco-theme';

vi.mock('monaco-editor', () => ({ editor: { defineTheme: vi.fn() } }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('expands shorthand CSS hex before passing colours to Monaco', () => {
  const tokens = new Map([
    ['--syn-error', '#f57'],
    ['--syn-warn', '#abc8'],
    ['--syn-default', '#e9fa'],
    ['--code-selection', '#c93'],
  ]);
  vi.stubGlobal('document', { documentElement: {} });
  vi.stubGlobal('getComputedStyle', () => ({
    getPropertyValue: (name: string) => tokens.get(name) ?? '',
  }));

  ensureTheme();

  const definition = vi.mocked(editor.defineTheme).mock.calls[0]?.[1];
  expect(definition?.rules).toEqual(
    expect.arrayContaining([
      { token: 'log-error', foreground: 'ff5577' },
      { token: 'log-warn', foreground: 'aabbcc88' },
    ]),
  );
  expect(definition?.colors['editor.foreground']).toBe('#ee99ffaa');
  expect(definition?.colors['editor.selectionBackground']).toBe('#cc9933');
});

it('applies opacity to a shorthand editor background', () => {
  vi.stubGlobal('document', { documentElement: {} });
  vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => '' }));

  ensureTheme({ surfaceColor: '#000', codeOpacity: 0.5 });

  const definition = vi.mocked(editor.defineTheme).mock.calls[0]?.[1];
  expect(definition?.colors['editor.background']).toBe('#00000080');
});
