import { describe, expect, it } from 'vitest';
import {
  decideShortcut,
  type ShortcutContext,
  shortcutFocusContext,
} from '../../webview/decide-shortcut';

const base: ShortcutContext = {
  inTerminal: false,
  inEditor: false,
  inFormField: false,
  defaultPrevented: false,
  combo: 'Mod+P',
};

describe('decideShortcut', () => {
  it('allows the escape hatch while the terminal is focused', () => {
    expect(decideShortcut({ ...base, inTerminal: true, combo: 'Ctrl+`' }, 'navFocusTerminal')).toBe(
      true,
    );
  });

  it('leaves Ctrl+Shift+F with the terminal while it is focused', () => {
    expect(
      decideShortcut({ ...base, inTerminal: true, combo: 'Mod+Shift+F' }, 'openGlobalSearch'),
    ).toBe(false);
  });

  it('allows the macOS Command binding for Find in Files while the terminal is focused', () => {
    expect(
      decideShortcut(
        { ...base, inTerminal: true, macCommand: true, combo: 'Mod+Shift+F' },
        'openGlobalSearch',
      ),
    ).toBe(true);
  });

  it('leaves tab-navigation chords with the terminal while it is focused', () => {
    const chords: [string, string][] = [
      ['navNextTab', 'Ctrl+Tab'],
      ['navPrevTab', 'Ctrl+Shift+Tab'],
      ['navPrevTabPage', 'Ctrl+PageUp'],
      ['navNextTabPage', 'Ctrl+PageDown'],
      ['navGoToTab', 'Mod+2'],
    ];
    for (const [id, combo] of chords) {
      expect(decideShortcut({ ...base, inTerminal: true, combo }, id)).toBe(false);
      expect(decideShortcut({ ...base, combo }, id)).toBe(true);
      expect(decideShortcut({ ...base, inTerminal: true, macCommand: true, combo }, id)).toBe(true);
    }
  });

  it('keeps Command+Z in the terminal instead of undoing an Explorer operation', () => {
    expect(
      decideShortcut({ ...base, inTerminal: true, macCommand: true, combo: 'Mod+Z' }, 'undo'),
    ).toBe(false);
  });

  it('still blocks other actions while the terminal is focused', () => {
    expect(decideShortcut({ ...base, inTerminal: true }, 'openSearch')).toBe(false);
    expect(decideShortcut({ ...base, inTerminal: true, combo: 'Mod+W' }, 'closeTab')).toBe(false);
    // Mod+S is global everywhere else (typing-guard) — the terminal reserve is not that list.
    expect(decideShortcut({ ...base, inTerminal: true, combo: 'Mod+S' }, 'save')).toBe(false);
    expect(decideShortcut({ ...base, inTerminal: true, combo: 'Mod+Shift+F' }, 'openSearch')).toBe(
      false,
    );
  });

  it('skips when a widget already consumed the key (defaultPrevented)', () => {
    expect(decideShortcut({ ...base, defaultPrevented: true }, 'openSearch')).toBe(false);
    // Editor pass-through: a key Monaco consumed (Ctrl+Z) is skipped without any special-casing.
    expect(
      decideShortcut({ ...base, inEditor: true, defaultPrevented: true, combo: 'Mod+Z' }, 'undo'),
    ).toBe(false);
  });

  it('still allows only Mod+S and Escape in a form field', () => {
    expect(decideShortcut({ ...base, inFormField: true, combo: 'Mod+S' }, 'save')).toBe(true);
    expect(decideShortcut({ ...base, inFormField: true, combo: 'Escape' }, 'closeTab')).toBe(true);
    expect(decideShortcut({ ...base, inFormField: true }, 'openSearch')).toBe(false);
    // Widening the terminal reserve must not leak into the form-field rule.
    expect(
      decideShortcut({ ...base, inFormField: true, combo: 'Mod+Shift+F' }, 'openGlobalSearch'),
    ).toBe(false);
  });

  it('routes Split Right from the Markdown editor but keeps ordinary form fields guarded', () => {
    const markdown = {
      tagName: 'DIV',
      isContentEditable: true,
      classList: { contains: (name: string) => name === 'markdown-editor__content' },
    } as unknown as Element;
    const formInput = { tagName: 'INPUT' } as Element;
    const context = { ...base, combo: 'Mod+\\', ...shortcutFocusContext(markdown) };
    expect(decideShortcut(context, 'splitEditorRight')).toBe(true);
    expect(decideShortcut({ ...context, defaultPrevented: true }, 'splitEditorRight')).toBe(false);
    expect(
      decideShortcut({ ...context, ...shortcutFocusContext(formInput) }, 'splitEditorRight'),
    ).toBe(false);
  });

  it('otherwise fires (editor pass-through / plain focus)', () => {
    expect(decideShortcut(base, 'openSearch')).toBe(true);
    expect(decideShortcut({ ...base, inEditor: true }, 'openSearch')).toBe(true);
  });

  it('evaluates the terminal reserved rule before defaultPrevented', () => {
    expect(
      decideShortcut(
        { ...base, inTerminal: true, defaultPrevented: true, combo: 'Ctrl+`' },
        'navFocusTerminal',
      ),
    ).toBe(true);
  });
});
