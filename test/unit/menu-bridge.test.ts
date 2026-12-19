// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MenuState } from '../../src/contracts/mac-shell';
import {
  closeTabOrWindow,
  createMenuReporter,
  type HistoryEditor,
  menuStateOf,
  runHistoryCommand,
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
      explorer: { undo: true, redo: true },
      focused: null,
    });
    expect(combos.openBoard).toBe('Mod+K');
    expect(combos.newSession).toBe('Mod+N');
    expect(combos.newWindow).toBe('Mod+Shift+N');
    expect(combos.nextSession).toBe('');
    expect(Object.keys(combos)).not.toContain('navNextTab');
  });

  const combosWith = (shortcuts: Record<string, string>) =>
    menuStateOf({
      shortcuts,
      unavailable: {},
      explorer: { undo: true, redo: true },
      focused: null,
    }).combos;

  it.each([
    ['Mod+ArrowLeft'],
    ['Mod+Shift+ArrowRight'],
    ['Mod+Backspace'],
    ['Mod+C'],
    ['Mod+V'],
    ['Mod+X'],
    ['Mod+A'],
    ['Mod+Q'],
    ['Mod+Shift+W'],
    ['Mod+Ctrl+F'],
  ])('gives the menu no key for a command on %s, which macOS or a text field uses', (combo) => {
    expect(combosWith({ previousSession: combo }).previousSession).toBe('');
  });

  it('gives a key two commands share to the one that also runs in a text field', () => {
    const { newSession, newWindow } = combosWith({ newWindow: 'Mod+N' });
    expect([newSession, newWindow]).toEqual(['', 'Mod+N']);
    const other = combosWith({ openBoard: 'Mod+K', openReview: 'Mod+K' });
    expect([other.openBoard, other.openReview]).toEqual(['Mod+K', '']);
  });

  it('lists only the commands that cannot run', () => {
    const of = (focused: Element | null) =>
      menuStateOf({
        shortcuts: {},
        unavailable: { save: true, openShell: false },
        explorer: { undo: true, redo: true },
        focused,
      }).disabled;
    expect(of(null)).toEqual(['save']);
    expect(of(terminal())).toEqual(['save', 'undo', 'redo']);
    expect(of(dialogButton())).toEqual(['save', 'undo', 'redo']);
    expect(of(field())).toEqual(['save']);
  });
});

it('menuStateOf greys out Undo and Redo when the file explorer has nothing to act on', () => {
  const of = (focused: Element | null, explorer: { undo: boolean; redo: boolean }) =>
    menuStateOf({ shortcuts: {}, unavailable: {}, explorer, focused }).disabled;
  expect(of(explorerRow(), { undo: false, redo: false })).toEqual(['undo', 'redo']);
  expect(of(explorerRow(), { undo: true, redo: false })).toEqual(['redo']);
  expect(of(null, { undo: false, redo: true })).toEqual(['undo']);
  expect(of(field(), { undo: false, redo: false })).toEqual([]);
  expect(of(focus('<webview></webview>', 'webview'), { undo: false, redo: false })).toEqual([]);
  expect(
    of(focus('<div class="monaco-editor"><textarea></textarea></div>', 'textarea'), {
      undo: false,
      redo: false,
    }),
  ).toEqual([]);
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
  const close = (o: {
    activeId?: string;
    mac: boolean;
    overlay?: boolean;
    dialogOpen?: boolean;
    covered?: boolean;
  }) => {
    const did: string[] = [];
    closeTabOrWindow({
      activeId: o.activeId ?? null,
      mac: o.mac,
      dismissOverlay: () => {
        if (o.overlay) did.push('overlay');
        return o.overlay === true;
      },
      dialogOpen: o.dialogOpen ?? false,
      covered: o.covered ?? false,
      uncover: () => did.push('uncover'),
      closeTab: (id) => did.push(`tab ${id}`),
      closeWindow: () => did.push('window'),
    });
    return did;
  };

  it('closes the active tab, and the window only on a Mac with no tab to close', () => {
    expect(close({ activeId: 'a', mac: true })).toEqual(['tab a']);
    expect(close({ mac: true })).toEqual(['window']);
    expect(close({ activeId: 'a', mac: false })).toEqual(['tab a']);
    expect(close({ mac: false })).toEqual([]);
  });

  it.each([['a'], [undefined]])('on a Mac closes only what is in front (tab %s)', (activeId) => {
    const all = { activeId, mac: true, overlay: true, dialogOpen: true, covered: true };
    expect(close(all)).toEqual(['overlay']);
    expect(close({ ...all, overlay: false })).toEqual([]);
    expect(close({ ...all, overlay: false, dialogOpen: false })).toEqual(['uncover']);
  });

  it('elsewhere still closes the tab whatever covers it', () => {
    const all = { mac: false, overlay: true, dialogOpen: true, covered: true };
    expect(close({ ...all, activeId: 'a' })).toEqual(['tab a']);
    expect(close(all)).toEqual([]);
  });
});
