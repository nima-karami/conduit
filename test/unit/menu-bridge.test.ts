// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MenuState } from '../../src/contracts/mac-shell';
import {
  closeTabOrWindow,
  createMenuReporter,
  type HistoryEditor,
  menuStateOf,
  runHistoryCommand,
  runMenuCommand,
} from '../../webview/menu-bridge';

function focus(html: string, selector: string): Element {
  document.body.innerHTML = html;
  const el = document.querySelector(selector);
  if (!el) throw new Error(`no ${selector}`);
  return el;
}
const terminal = () => focus('<textarea class="xterm-helper-textarea"></textarea>', 'textarea');
const field = () => focus('<input>', 'input');
const dialogButton = () => focus('<div role="alertdialog"><button>OK</button></div>', 'button');
const explorerRow = () => focus('<div tabindex="0" class="row"></div>', '.row');

afterEach(() => {
  document.body.innerHTML = '';
});

describe('menuStateOf', () => {
  it('reports the effective binding of every menu command and New Window', () => {
    const { combos } = menuStateOf({
      shortcuts: { openBoard: 'Mod+K' },
      unavailable: {},
      focused: null,
    });
    expect(combos.openBoard).toBe('Mod+K');
    expect(combos.newSession).toBe('Mod+N');
    expect(combos.newWindow).toBe('Mod+Shift+N');
    expect(combos.nextSession).toBe('');
    expect(Object.keys(combos)).not.toContain('navNextTab');
  });

  it('lists only the commands that cannot run', () => {
    const of = (focused: Element | null) =>
      menuStateOf({ shortcuts: {}, unavailable: { save: true, openShell: false }, focused })
        .disabled;
    expect(of(null)).toEqual(['save']);
    expect(of(terminal())).toEqual(['save', 'undo', 'redo']);
    expect(of(dialogButton())).toEqual(['save', 'undo', 'redo']);
    expect(of(field())).toEqual(['save']);
  });
});

it('createMenuReporter posts the first state and then only changes', () => {
  const post = vi.fn();
  const report = createMenuReporter(post);
  const state = (save: string): MenuState => ({ combos: { save }, disabled: [] });
  report(state('Mod+S'));
  report(state('Mod+S'));
  report(state('Mod+K'));
  expect(post.mock.calls.map(([s]) => s.combos.save)).toEqual(['Mod+S', 'Mod+K']);
});

describe('runMenuCommand', () => {
  const run = vi.fn();
  beforeEach(() => run.mockClear());
  const send = (
    command: Parameters<typeof runMenuCommand>[0]['command'],
    byKey: boolean,
    focused: Element | null,
    shortcuts: Record<string, string> = {},
  ) => {
    run.mockClear();
    runMenuCommand({ command, byKey }, { shortcuts, focused, run });
    return run.mock.calls.length;
  };

  it('puts a key press through the focus table', () => {
    expect(send('openBoard', true, terminal())).toBe(1);
    expect(send('openBoard', true, terminal(), { openBoard: 'Ctrl+K' })).toBe(0);
    expect(send('openBoard', true, field())).toBe(0);
    expect(send('openBoard', true, dialogButton())).toBe(0);
    expect(send('save', true, field())).toBe(1);
    expect(send('openBoard', true, explorerRow())).toBe(1);
  });

  it('always runs a click', () => {
    expect(send('openBoard', false, field())).toBe(1);
    expect(send('openBoard', false, dialogButton())).toBe(1);
    expect(send('openBoard', false, terminal(), { openBoard: 'Ctrl+K' })).toBe(1);
  });

  it('runs the menu-only commands', () => {
    expect(send('openAbout', false, field())).toBe(1);
    expect(send('openReleaseNotes', true, field())).toBe(1);
  });
});

describe('runHistoryCommand', () => {
  const explorer = vi.fn();
  const execCommand = vi.fn(() => true);
  beforeEach(() => {
    explorer.mockClear();
    execCommand.mockClear();
    Object.assign(document, { execCommand });
  });
  const undo = (focused: Element | null, editors: HistoryEditor[] = []) =>
    runHistoryCommand('undo', { focused, editors, explorer });

  it('undoes in the focused editor', () => {
    const editor = { hasTextFocus: () => true, trigger: vi.fn() };
    const other = { hasTextFocus: () => false, trigger: vi.fn() };
    const el = focus('<div class="monaco-editor"><textarea></textarea></div>', 'textarea');
    undo(el, [other, editor]);
    expect(editor.trigger).toHaveBeenCalledExactlyOnceWith('menu', 'undo', null);
    expect(other.trigger).not.toHaveBeenCalled();
    expect(explorer).not.toHaveBeenCalled();
  });

  it('undoes in a plain field, including the editor find box', () => {
    undo(field());
    undo(focus('<div class="monaco-editor"><input></div>', 'input'), [
      { hasTextFocus: () => false, trigger: vi.fn() },
    ]);
    expect(execCommand.mock.calls).toEqual([['undo'], ['undo']]);
    expect(explorer).not.toHaveBeenCalled();
  });

  it('undoes in the focused web tab', () => {
    const guest = focus('<webview></webview>', 'webview');
    const guestUndo = vi.fn();
    Object.assign(guest, { undo: guestUndo });
    undo(guest);
    expect(guestUndo).toHaveBeenCalledOnce();
    expect(explorer).not.toHaveBeenCalled();
  });

  it('never undoes a file operation from a terminal or behind a dialog', () => {
    undo(terminal());
    undo(dialogButton());
    expect(explorer).not.toHaveBeenCalled();
    expect(execCommand).not.toHaveBeenCalled();
  });

  it('otherwise undoes in the file explorer', () => {
    undo(explorerRow());
    undo(null);
    expect(explorer).toHaveBeenCalledTimes(2);
  });
});

describe('closeTabOrWindow', () => {
  const close = (activeId: string | null, mac: boolean) => {
    const closeTab = vi.fn();
    const closeWindow = vi.fn();
    closeTabOrWindow({ activeId, mac, closeTab, closeWindow });
    return [closeTab.mock.calls, closeWindow.mock.calls.length];
  };

  it('closes the active tab, and the window only on a Mac with no tab to close', () => {
    expect(close('a', true)).toEqual([[['a']], 0]);
    expect(close(null, true)).toEqual([[], 1]);
    expect(close('a', false)).toEqual([[['a']], 0]);
    expect(close(null, false)).toEqual([[], 0]);
  });
});
