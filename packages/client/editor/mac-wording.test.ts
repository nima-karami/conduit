// Acceptance criterion 10 of docs/specs/archive/2026-12-18-mac-app.md: on a Mac no user-visible string
// says Ctrl for a Command shortcut, or taskbar.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { transformSync } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

/** Files whose text is checked. A lane that fixes the wording in another file adds it here. */
const FILES = [
  'apps/desktop/main/shell/app-menu.ts',
  'packages/client/app.tsx',
  'packages/client/menu-bridge.ts',
  'packages/client/editor/editor-menu.ts',
  'packages/client/sessions/sidebar-strings.ts',
  'packages/client/agent-setup/agent-setup-strings.ts',
  'packages/client/messages/conduit-mcp-strings.ts',
  'packages/client/messages/refusal-strings.ts',
  'packages/client/permissions/permissions-strings.ts',
  'packages/client/terminal/terminal-pane.tsx',
  'packages/client/sessions/sidebar.tsx',
  'packages/client/editor/doc-tabs.tsx',
  'packages/client/notes/note-thread.tsx',
];

/** Text shown only off macOS, by file. Each needs a Mac form asserted by a test. */
const OFF_MAC: Readonly<Record<string, readonly string[]>> = {
  'packages/client/notes/note-thread.tsx': ['Ctrl/Cmd+Enter'],
};

/** The combo grammar's own token, which is never shown. */
const GRAMMAR_TOKEN = /"Ctrl"|\bCtrl:/g;
const WRONG_ON_MAC = /.{0,40}\b(?:Ctrl|[Tt]askbar)\b.{0,40}/g;

/** The offending snippets, once minifying has dropped every comment. */
function wrongText(source: string, offMac: readonly string[] = []): string[] {
  const { code } = transformSync(source, {
    loader: 'tsx',
    jsx: 'preserve',
    charset: 'utf8',
    minifyWhitespace: true,
  });
  const judged = offMac.reduce(
    (text, allowed) => text.replaceAll(allowed, ''),
    code.replace(GRAMMAR_TOKEN, ''),
  );
  return judged.match(WRONG_ON_MAC) ?? [];
}

describe('wording on a Mac', () => {
  it('the scan sees strings, templates and JSX text, and ignores comments and key checks', () => {
    const source = [
      "const a = 'Ctrl+A';",
      'const b = `Ctrl+B`;',
      'const c = <i title="Taskbar flash" />;',
      'const d = <i>Ctrl+D</i>;',
      '// Ctrl+E',
      'const f = e.ctrlKey;',
    ].join('\n');
    expect(
      wrongText(source)
        .join()
        .match(/Ctrl\+[A-Z]|Taskbar/g),
    ).toEqual(['Ctrl+A', 'Ctrl+B', 'Taskbar', 'Ctrl+D']);
    expect(wrongText("const a = 'Ctrl+A';", ['Ctrl+A'])).toEqual([]);
  });

  it.each(FILES)('%s names no Ctrl shortcut or taskbar', (file) => {
    const source = readFileSync(join(__dirname, '../../..', file), 'utf8');
    expect(wrongText(source, OFF_MAC[file])).toEqual([]);
  });

  describe('rendered', () => {
    beforeAll(() => {
      vi.resetModules();
      vi.stubGlobal('navigator', { platform: 'MacIntel' });
    });
    afterAll(() => {
      vi.unstubAllGlobals();
      vi.resetModules();
    });

    it('every default binding uses symbols', async () => {
      const s = await import('../shortcuts');
      for (const { defaultCombo } of s.SHORTCUT_ACTIONS) {
        expect(s.formatCombo(defaultCombo)).not.toMatch(/Ctrl|Mod|Alt|Shift|\+/);
        expect(s.formatComboCompact(defaultCombo)).not.toMatch(/Ctrl|Mod|Alt|Shift|\+/);
      }
    });

    it('the editor menu, settings tip and send hint use symbols', async () => {
      const { buildEditorMenuItems } = await import('./editor-menu');
      const items = buildEditorMenuItems({
        readOnly: false,
        hasSelection: true,
        canGoToDefinition: true,
        hasChanges: true,
        changeCombos: { next: 'Mod+F7', prev: 'Mod+Shift+F7' },
      });
      const hint = (id: string) => items.find((i) => i.id === id)?.hint;
      expect(hint('goToImplementations')).toBe('⌘F12');
      expect(hint('findAllReferences')).toBe('⌥⇧F12');
      expect(hint('nextChange')).toBe('⌘F7');
      expect(hint('prevChange')).toBe('⇧⌘F7');
      const { CHROME_STR } = await import('../shell/chrome-strings');
      expect(CHROME_STR.settingsTip('⌘,')).toBe('Settings (⌘,)');
      expect(CHROME_STR.settingsTip(undefined)).toBe('Settings');
      const { MCP_STR } = await import('../messages/conduit-mcp-strings');
      expect(MCP_STR.composeSendShortcut).toBe('⌘↩');
      expect(MCP_STR.composeCancelShortcut).toBe('Esc');
    });

    it('the note composer says which key saves', async () => {
      const { renderToStaticMarkup } = await import('react-dom/server');
      const { createElement } = await import('react');
      const { NoteComposer } = await import('../notes/note-thread');
      const html = renderToStaticMarkup(
        createElement(NoteComposer, { label: 'Note', onSave: () => {}, onCancel: () => {} }),
      );
      expect(html).toContain('⌘↩ to save · Esc to cancel');
    });
  });
});
