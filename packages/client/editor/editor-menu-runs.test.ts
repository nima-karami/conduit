// @vitest-environment jsdom
// Against the real editor: a menu row that names something Monaco can't run does nothing, silently.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as monaco from 'monaco-editor/esm/vs/editor/edcore.main.js';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cutSelection, pasteClipboard, runEditorCommand } from '../monaco/monaco-commands';
import { buildEditorMenuItems } from './editor-menu';

// What the editor asks of a browser while it is imported and created; jsdom has none of it.
vi.hoisted(() => {
  window.matchMedia = (() => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  })) as never;
  document.queryCommandSupported = () => true;
  window.CSS = { escape: (text: string) => text } as never;
  const nothing = new Proxy(
    {},
    {
      get: (_, key) => (key === 'measureText' ? () => ({ width: 8 }) : () => ({})),
      set: () => true,
    },
  );
  HTMLCanvasElement.prototype.getContext = (() => nothing) as never;
});

const element = document.createElement('div');
document.body.append(element);
// Its own model would be thrown away when a test shows another.
const editor = monaco.editor.create(element, {
  model: monaco.editor.createModel(''),
  // Monaco rejects this one's timer, unheard, when the editor shows another file.
  occurrencesHighlight: 'off',
  // It measures lines against a layout jsdom does not have.
  minimap: { enabled: false },
});
afterAll(() => editor.dispose());

const clipboard = { writeText: vi.fn(async () => {}), readText: vi.fn(async () => 'new') };
Object.defineProperty(navigator, 'clipboard', { value: clipboard });
beforeEach(() => {
  vi.clearAllMocks();
  editor.setValue('one two');
});

const items = buildEditorMenuItems({
  readOnly: false,
  hasSelection: true,
  canGoToDefinition: true,
  hasChanges: true,
});

it('every command in the menu is one the editor can run', () => {
  const viewer = readFileSync(join(__dirname, 'code-viewer.tsx'), 'utf8');
  for (const { action } of items) {
    if (action.kind !== 'action' && action.kind !== 'nav') continue;
    const id = action.actionId;
    // The app's own are added by the viewer to each editor it makes.
    if (id.startsWith('agentdeck.')) expect(viewer).toContain(`id: '${id}'`);
    else expect(runEditorCommand(editor, id, { dryRun: true }), id).not.toBe(false);
  }
});

describe('what the menu does to the text', () => {
  const select = (from: number, to: number) =>
    editor.setSelection(new monaco.Selection(1, from, 1, to));

  it('selects all of it', async () => {
    select(1, 1);
    await runEditorCommand(editor, 'editor.action.selectAll');
    expect(editor.getModel()?.getValueInRange(editor.getSelection() as never)).toBe('one two');
  });

  it('cuts the selection to the clipboard', async () => {
    select(1, 5);
    await cutSelection(editor);
    expect(clipboard.writeText).toHaveBeenCalledExactlyOnceWith('one ');
    expect(editor.getValue()).toBe('two');
  });

  it('keeps the text when the clipboard refuses it', async () => {
    clipboard.writeText.mockRejectedValueOnce(new Error('denied'));
    select(1, 5);
    expect(await cutSelection(editor)).toBe(false);
    expect(editor.getValue()).toBe('one two');
  });

  it('pastes over the selection, and says when the clipboard may not be read', async () => {
    select(1, 4);
    expect(await pasteClipboard(editor)).toBe(true);
    expect(editor.getValue()).toBe('new two');
    clipboard.readText.mockRejectedValueOnce(new Error('denied'));
    expect(await pasteClipboard(editor)).toBe(false);
    expect(editor.getValue()).toBe('new two');
  });

  it.each([
    ['writeText', cutSelection],
    ['readText', pasteClipboard],
  ] as const)('leaves a file alone that opened before %s answered', async (asked, run) => {
    let answer!: (text: string) => void;
    const waits = new Promise<never>((resolve) => {
      answer = resolve as never;
    });
    clipboard[asked].mockReturnValueOnce(waits);
    select(1, 5);
    const first = editor.getModel();
    const done = run(editor);
    const other = monaco.editor.createModel('other file');
    editor.setModel(other);
    answer('new');
    expect(await done).toBe(true);
    expect(other.getValue()).toBe('other file');
    expect(first?.getValue()).toBe('one two');
    editor.setModel(first);
    other.dispose();
  });

  it('cuts nothing when the text changed before the clipboard answered', async () => {
    select(1, 5);
    clipboard.writeText.mockImplementationOnce(async () => {
      editor.getModel()?.setValue('changed since');
    });
    expect(await cutSelection(editor)).toBe(true);
    expect(editor.getValue()).toBe('changed since');
  });
});
