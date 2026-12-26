import { describe, expect, it } from 'vitest';
import {
  consumesRepeat,
  decideShortcut,
  type ShortcutContext,
  shortcutFocusContext,
} from './decide-shortcut';
import { SHORTCUT_ACTIONS } from './shortcuts';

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

const where = { inTerminal: false, inEditor: false, inFormField: false, defaultPrevented: false };
const FOCUS = {
  terminal: { ...where, inTerminal: true },
  field: { ...where, inFormField: true },
  editor: { ...where, inEditor: true },
  page: where,
  consumed: { ...where, defaultPrevented: true },
};
const ALL = SHORTCUT_ACTIONS.map((a) => a.id);
const comboOf = (id: string) => SHORTCUT_ACTIONS.find((a) => a.id === id)?.defaultCombo ?? '';

describe('the focus table off macOS', () => {
  const runs = (focus: keyof typeof FOCUS) =>
    ALL.filter((id) => decideShortcut({ ...FOCUS[focus], combo: comboOf(id) }, id));

  it.each([
    ['terminal', ['navFocusTerminal']],
    ['field', ['save']],
    ['editor', ALL],
    ['page', ALL],
    ['consumed', []],
  ] as const)('%s runs exactly the actions it always has', (focus, expected) => {
    expect(runs(focus)).toEqual(expected);
  });
});

// docs/specs/archive/2026-12-18-mac-app.md §2, focus table.
describe('the focus table on macOS', () => {
  const FIELD = ['newWindow', 'openSettings', 'redo', 'save', 'undo'];
  const runs = (focus: Partial<ShortcutContext>, comboFor: (id: string) => string) =>
    ALL.filter((id) => {
      const combo = comboFor(id);
      const mods = combo.split('+').slice(0, -1);
      const macCommand = mods.includes('Mod') && !mods.includes('Ctrl');
      return decideShortcut({ ...where, ...focus, mac: true, macCommand, combo }, id);
    });
  const command = () => 'Mod+K';
  const control = () => 'Ctrl+K';

  it('runs every Command chord in the terminal except file undo and redo', () => {
    expect(runs({ inTerminal: true }, command)).toEqual(
      ALL.filter((id) => id !== 'undo' && id !== 'redo'),
    );
  });

  it('leaves Control chords to the shell, except the tab and focus keys', () => {
    expect(runs({ inTerminal: true }, control).sort()).toEqual([
      'navFocusTerminal',
      'navGoToTab',
      'navNextTab',
      'navNextTabPage',
      'navPrevTab',
      'navPrevTabPage',
    ]);
  });

  it('leaves a tab key rebound to an Option chord with the shell', () => {
    expect(runs({ inTerminal: true }, () => 'Alt+K')).toEqual(['navFocusTerminal']);
  });

  it.each([['inFormField'], ['inDialog']] as const)('%s runs only the listed commands', (at) => {
    expect(runs({ [at]: true }, command).sort()).toEqual(FIELD);
    expect(runs({ [at]: true }, control)).toEqual([]);
  });

  it('runs everything in the editor, after the editor has had the key', () => {
    expect(runs({ inEditor: true }, command)).toEqual(ALL);
    expect(runs({ inEditor: true, defaultPrevented: true }, command)).toEqual([]);
  });

  it('runs everything from a web tab or plain focus', () => {
    expect(runs({}, command)).toEqual(ALL);
  });
});

it('a held Close Tab runs once on a Mac, and repeats elsewhere as before', () => {
  expect(consumesRepeat('closeTab', { mac: true, repeat: true })).toBe(true);
  expect(consumesRepeat('closeTab', { mac: true, repeat: false })).toBe(false);
  expect(consumesRepeat('closeTab', { mac: false, repeat: true })).toBe(false);
  expect(consumesRepeat('navNextTab', { mac: true, repeat: true })).toBe(false);
});

describe('⌘ keys that edit text on a Mac', () => {
  const inField = { ...base, mac: true, macCommand: true, inFormField: true };
  it.each(['Mod+C', 'Mod+ArrowLeft', 'Mod+Shift+ArrowUp', 'Mod+Backspace'])(
    'keep editing in a field when Save is bound to %s',
    (combo) => {
      expect(decideShortcut({ ...inField, combo }, 'save')).toBe(false);
      expect(decideShortcut({ ...inField, inFormField: false, combo }, 'save')).toBe(true);
    },
  );

  it('do not cover other chords with the same keys', () => {
    for (const combo of ['Mod+S', 'Mod+Shift+A', 'Mod+Alt+ArrowLeft'])
      expect(decideShortcut({ ...inField, combo }, 'save')).toBe(true);
  });
});
