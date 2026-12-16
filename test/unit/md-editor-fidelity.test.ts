// @vitest-environment jsdom
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createTimer } from '@milkdown/kit/ctx';
import { undo } from '@milkdown/kit/prose/history';
import { AllSelection, NodeSelection, TextSelection } from '@milkdown/kit/prose/state';
import { EditorView } from '@milkdown/kit/prose/view';
import { act, createElement, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { splitMarkdown } from '../../src/md-blocks';
import { type MdSpliceItem, spliceMarkdown } from '../../src/md-splice';
import { fixtureVariants } from '../../tools/md-fixture-variants.mjs';
import {
  MarkdownEditor,
  type MarkdownEditorHandle,
} from '../../webview/components/markdown-editor';
import * as emitter from '../../webview/md-editor-emit';
import { SlugFactory } from '../../webview/slugify';

vi.mock('../../webview/components/mermaid-diagram', () => ({
  MermaidDiagram: () => null,
}));

const fixture = readFileSync(
  path.join(__dirname, '../fixtures/markdown/all-constructs.md'),
  'utf8',
);
let root: Root | undefined;
let host: HTMLDivElement | undefined;

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  host?.remove();
  vi.restoreAllMocks();
});
afterAll(async () => {
  await new Promise((resolve) => setTimeout(resolve, createTimer('default').timeout));
  await new Promise((resolve) => setImmediate(resolve));
});

async function mount(initial: string) {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  const ref = createRef<MarkdownEditorHandle>();
  const onText = vi.fn<(next: string) => void>();
  const onRefused = vi.fn();
  const split = vi.spyOn(emitter, 'emitMarkdown');
  const setProps = vi.spyOn(EditorView.prototype, 'setProps');
  const onLinkActivate = vi.fn();
  const onDocChanged = vi.fn();
  async function renderText(text: string) {
    await act(async () => {
      root?.render(
        createElement(MarkdownEditor, {
          ref,
          text,
          readOnly: false,
          path: '/tmp/doc.md',
          onText,
          onRefused,
          onLinkActivate,
          onDocChanged,
        }),
      );
    });
  }
  await renderText(initial);
  for (let i = 0; i < 50 && !ref.current?.contentDom(); i += 1) {
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  }
  const dom = ref.current?.contentDom();
  const mountedView = setProps.mock.contexts.find(
    (candidate): candidate is EditorView =>
      candidate instanceof EditorView && candidate.dom === dom,
  );
  setProps.mockRestore();
  if (!mountedView) throw new Error('Markdown editor did not mount');
  const view = mountedView;
  function kindCheck() {
    for (const result of split.mock.results) {
      if (result.type === 'return' && result.value && 'base' in result.value) {
        expect(result.value.base.blocks).toEqual(splitMarkdown(result.value.base.text));
      }
    }
  }
  function result() {
    kindCheck();
    return onText.mock.lastCall?.[0];
  }
  async function select(pos: number) {
    await act(async () =>
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos))),
    );
  }
  async function key(key: string, modifiers: KeyboardEventInit = {}) {
    const event = new KeyboardEvent('keydown', {
      key,
      bubbles: true,
      cancelable: true,
      ...modifiers,
    });
    await act(async () => {
      view.someProp('handleKeyDown', (handler) => handler(view, event));
    });
  }
  return { view, dom, ref, onText, onRefused, select, key, result, kindCheck, renderText };
}

it('open fixture and variants emits nothing', async () => {
  for (const text of Object.values(fixtureVariants(fixture))) {
    const editor = await mount(text);
    expect(editor.onText).not.toHaveBeenCalled();
    expect(editor.onRefused).not.toHaveBeenCalled();
    expect(editor.dom?.querySelector('[data-source-line]')).toBeNull();
    expect(editor.ref.current?.elementForLine?.(1)).toBe(editor.dom?.firstElementChild);
    await act(async () => root?.unmount());
    root = undefined;
    host?.remove();
  }
});

it('typing in paragraph 2 changes only its lines', async () => {
  const source = '\uFEFF_first_\r\n\r\n\r\nsecond\r\n\r\n<!--  keep  -->\r\n';
  const editor = await mount(source);
  const pos = editor.view.state.doc.child(0).nodeSize + 1;
  await act(async () => editor.view.dispatch(editor.view.state.tr.insertText('edited ', pos)));
  expect(editor.result()).toBe(source.replace('second', 'edited second'));
});

it('Mod-Shift-ArrowUp diff only reorders and undo only reverses the move', async () => {
  const editor = await mount('_first_\n\n__second__\n\nthird\n');
  await act(async () => editor.view.dispatch(editor.view.state.tr.insertText('!', 2)));
  const typed = editor.result();
  expect(typed).toBe('*f!irst*\n\n__second__\n\nthird\n');
  await editor.select(editor.view.state.doc.child(0).nodeSize + 1);
  await editor.key('ArrowUp', { ctrlKey: true, shiftKey: true });
  expect(editor.result()).toBe('__second__\n\n*f!irst*\n\nthird\n');
  await act(async () => expect(undo(editor.view.state, editor.view.dispatch)).toBe(true));
  expect(editor.result()).toBe(typed);
});

it('list item move keeps markers and undo only reverses the move', async () => {
  const editor = await mount('* _first_\n* __second__\n');
  await act(async () => editor.view.dispatch(editor.view.state.tr.insertText('!', 4)));
  const typed = editor.result();
  expect(typed).toBe('* *f!irst*\n* __second__\n');
  const pos = editor.view.state.doc.child(0).child(0).nodeSize + 3;
  await editor.select(pos);
  await editor.key('ArrowUp', { ctrlKey: true, shiftKey: true });
  expect(editor.result()).toBe('* __second__\n* *f!irst*\n');
  await act(async () => expect(undo(editor.view.state, editor.view.dispatch)).toBe(true));
  expect(editor.result()).toBe(typed);
});

it('moves the block under a newly placed DOM caret before ProseMirror updates its selection', async () => {
  const editor = await mount('First\n\nSecond\n');
  const second = editor.dom?.lastElementChild?.firstChild;
  expect(second).toBeTruthy();
  editor.view.focus();
  expect(editor.view.state.selection.$head.parent.textContent).toBe('First');
  document.getSelection()?.collapse(second ?? null, 1);
  vi.spyOn(editor.view, 'coordsAtPos').mockReturnValue({ left: 0, right: 8, top: 0, bottom: 16 });

  await editor.key('ArrowUp', { ctrlKey: true, shiftKey: true });
  expect(editor.result()).toBe('Second\n\nFirst\n');
});

it('emits Markdown when the task node view changes its checked attribute', async () => {
  const editor = await mount('- [ ] First\n- [ ] Second\n');
  const checkbox = editor.dom?.querySelector<HTMLInputElement>('input[type=checkbox]');
  expect(checkbox).toBeTruthy();
  await act(async () => checkbox?.click());
  expect(checkbox?.checked).toBe(true);
  expect(editor.result()).toBe('- [x] First\n- [ ] Second\n');
});

it('reloads external text while focused without emitting it as an edit', async () => {
  const editor = await mount('First\n\nSecond\n');
  await editor.select(editor.view.state.doc.child(0).nodeSize + 3);
  editor.view.focus();
  expect(editor.view.hasFocus()).toBe(true);

  await editor.renderText('Changed\n\nSecond\n');
  expect(editor.dom?.textContent).toBe('ChangedSecond');
  expect(editor.view.state.selection.$head.parent.textContent).toBe('Second');
  expect(editor.view.state.selection.$head.parentOffset).toBe(2);
  expect(editor.onText).not.toHaveBeenCalled();

  await act(async () => {
    editor.view.dispatch(editor.view.state.tr.insertText('!'));
  });
  expect(editor.result()).toBe('Changed\n\nSe!cond\n');
});

it('typing "# x" mid-paragraph saves escaped and reopens as text', async () => {
  const editor = await mount('before\nafter');
  await act(async () => editor.view.dispatch(editor.view.state.tr.insertText('# x ', 8)));
  expect(editor.result()).toBe('before\n\\# x after');
  expect(editor.view.state.doc.firstChild?.type.name).toBe('paragraph');
});

it('--- at top writes ***', async () => {
  const editor = await mount('body\n');
  const rule = editor.view.state.schema.nodes.hr.create();
  await act(async () => editor.view.dispatch(editor.view.state.tr.insert(0, rule)));
  expect(editor.result()).toBe('***\n\nbody\n');
});

it('hard break writes backslash', async () => {
  const editor = await mount('one two');
  await editor.select(5);
  await editor.key('Enter', { shiftKey: true });
  expect(editor.result()).toBe(['one ' + '\\', 'two'].join('\n'));
});

it('undo to original emits the original text', async () => {
  const editor = await mount('_first_\n\nbody\n');
  await act(async () => editor.view.dispatch(editor.view.state.tr.insertText('!', 4)));
  expect(editor.result()).toBe('*fir!st*\n\nbody\n');
  await act(async () => expect(undo(editor.view.state, editor.view.dispatch)).toBe(true));
  expect(editor.result()).toBe('_first_\n\nbody\n');
});

it('reports the refused block text and undoes the refused edit without emitting', async () => {
  const editor = await mount('first\n\nsecond\n');
  vi.mocked(emitter.emitMarkdown).mockReturnValueOnce({ reason: 'parse-back mismatch' });
  const pos = editor.view.state.doc.child(0).nodeSize + 1;
  await act(async () => editor.view.dispatch(editor.view.state.tr.insertText('edited ', pos)));
  expect(editor.onRefused).toHaveBeenCalledWith('parse-back mismatch', 'edited second');
  await act(async () => expect(editor.ref.current?.undo()).toBe(true));
  expect(editor.view.state.doc.child(1).textContent).toBe('second');
  expect(editor.onText).not.toHaveBeenCalled();
});

it('copies the source of a refused paragraph containing inline math', async () => {
  const editor = await mount('Before $$x$$ after\n');
  vi.mocked(emitter.emitMarkdown).mockReturnValueOnce({ reason: 'parse-back mismatch' });
  await act(async () => editor.view.dispatch(editor.view.state.tr.insertText('Edited ', 1)));
  expect(editor.onRefused).toHaveBeenCalledWith('parse-back mismatch', 'Edited Before $$x$$ after');
});

it('refusal emits nothing and calls onRefused', async () => {
  const editor = await mount('Paragraph');
  const node = editor.view.state.schema.nodes.md_raw_block.create({ value: 'plain paragraph' });
  await act(async () =>
    editor.view.dispatch(
      editor.view.state.tr.replaceWith(0, editor.view.state.doc.content.size, node),
    ),
  );
  expect(editor.onText).not.toHaveBeenCalled();
  expect(editor.onRefused).toHaveBeenCalledWith('parse-back mismatch', 'plain paragraph');
});

it('Enter twice writes no <br />', async () => {
  const editor = await mount('beforeafter');
  await editor.select(7);
  await editor.key('Enter');
  await editor.key('Enter');
  expect(editor.result()).toBe('before\n\nafter');
});

it('reference link in an edited paragraph keeps its [text][ref] source', async () => {
  const editor = await mount('A [text][ref].\n\n[ref]: https://example.com\n');
  await act(async () => editor.view.dispatch(editor.view.state.tr.insertText('Edited ', 1)));
  expect(editor.result()).toBe('Edited A [text][ref].\n\n[ref]: https://example.com\n');
});

it('refuses a divider typed after an unclosed opening delimiter', async () => {
  const original = '---\n\none\n\ntwo\n\nthree\n\nx---\n\nlast\n';
  const editor = await mount(original);
  const { view } = editor;
  let from = 1;
  for (let index = 0; index < 4; index += 1) from += view.state.doc.child(index).nodeSize;
  const to = from + 'x---'.length;
  await act(async () => {
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, from, to)));
    expect(
      view.someProp('handleTextInput', (handler) =>
        handler(view, from, to, '---', () => view.state.tr.insertText('---', from, to)),
      ),
    ).toBe(true);
  });
  expect(editor.onText).not.toHaveBeenCalled();
  expect(editor.onRefused).toHaveBeenCalledWith('parse-back mismatch', '---');
  await act(async () => expect(editor.ref.current?.undo()).toBe(true));
  expect(view.state.doc.child(4).textContent).toBe('x---');
  expect(editor.onText).not.toHaveBeenCalled();
});

it.each([
  ['x---', false],
  ['xyz', true],
])(
  'handles a DOM replacement of %s with a divider without moving it to the top',
  async (before, refused) => {
    const original = `---\n\n# Title refused\n\none\n\ntwo\n\nthree\n\n${before}\n\nlast\n`;
    const editor = await mount(original);
    const { view, dom } = editor;
    const paragraph = Array.from(dom?.querySelectorAll('p') ?? []).find(
      (el) => el.textContent === before,
    );
    const text = paragraph?.firstChild;
    if (!(text instanceof Text)) throw new Error('Expected a paragraph text node');
    expect(dom?.firstElementChild?.tagName).toBe('HR');
    expect(dom?.querySelectorAll(':scope > hr')).toHaveLength(1);
    const from = view.posAtDOM(text, 0);
    const dispatch = vi.spyOn(view, 'dispatch');
    vi.spyOn(view, 'coordsAtPos').mockReturnValue({ left: 0, right: 8, top: 0, bottom: 16 });
    const selection = window.getSelection();
    view.focus();
    selection?.setBaseAndExtent(text, 0, text, text.length);
    expect(selection?.toString()).toBe(before);

    await act(async () => {
      text.data = '---';
      selection?.collapse(text, 3);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const edit = dispatch.mock.calls.find(([transaction]) => transaction.docChanged)?.[0];
    expect(edit?.steps[0]?.toJSON()).toMatchObject(
      refused
        ? { stepType: 'replace', from: from - 1 }
        : { stepType: 'replace', from, to: from + 1 },
    );
    expect(view.state.doc.child(0).type.name).toBe('hr');
    expect(view.state.doc.child(1).textContent).toBe('Title refused');
    if (refused) {
      expect(view.state.doc.child(5).type.name).toBe('hr');
      expect(editor.onRefused).toHaveBeenCalledWith('parse-back mismatch', '---');
      expect(editor.onText).not.toHaveBeenCalled();
      await act(async () => expect(editor.ref.current?.undo()).toBe(true));
      expect(view.state.doc.child(5).textContent).toBe(before);
    } else {
      expect(view.state.doc.child(5).textContent).toBe('---');
      expect(dom?.querySelectorAll(':scope > hr')).toHaveLength(1);
      expect(editor.onRefused).not.toHaveBeenCalled();
      expect(editor.result()).toBe(original.replace('x---', '\\---'));
    }
  },
);

it('matches whole-document verdicts over 500 seeded fixture edits', () => {
  const blocks = splitMarkdown(fixture);
  const kinds = blocks.map(({ kind }) => kind);
  const shapes = blocks.map((block) => block.shape);
  let seed = 1234567;
  function choose(limit: number) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed % limit;
  }
  const insertions = ['x', '', '```', '- ', '> ', '\n\n', '\n---\n'];
  for (let sample = 0; sample < 500; sample += 1) {
    const removeDelimiter = sample % 20 === 0;
    const index = removeDelimiter ? 0 : choose(blocks.length);
    const block = blocks[index];
    const at = choose(block.source.length);
    const insertion = insertions[choose(insertions.length)];
    const source = removeDelimiter
      ? block.source.replace(/^---[ \t]*(?:\r?\n|$)/m, '')
      : block.source.slice(0, at) + insertion + block.source.slice(at + (insertion ? 0 : 1));
    const items: MdSpliceItem[] = blocks.map(({ index: oldIndex }) =>
      oldIndex === index ? { kind: 'new', source, replaces: oldIndex } : { kind: 'keep', oldIndex },
    );
    const next = spliceMarkdown(fixture, blocks, items);
    const full = splitMarkdown(next);
    const expected =
      full.length === kinds.length &&
      full.every((block, i) => block.kind === kinds[i] && block.shape === shapes[i]);
    const assembled = emitter.validateMarkdownWindows(
      { text: fixture, blocks },
      next,
      items,
      kinds,
      shapes,
    );
    expect(Boolean(assembled), `edit ${sample} in block ${index}`).toBe(expected);
    if (assembled) expect(assembled).toEqual(full);
  }
});

it('emits 50 CHANGELOG edits with median below 16 ms', async () => {
  const text = readFileSync(path.join(__dirname, '../../CHANGELOG.md'), 'utf8');
  const prefix = /^# Changelog\r?\n\r?\nA/.exec(text)?.[0];
  if (!prefix) throw new Error('CHANGELOG no longer starts with the benchmark paragraph');
  const suffix = text.slice(prefix.length);
  const editor = await mount(text);
  const pos = editor.view.state.doc.child(0).nodeSize + 2;
  const times: number[] = [];
  for (let i = 0; i < 50; i += 1) {
    await act(async () => {
      const tr = editor.view.state.tr.insertText('x', pos + i);
      const start = performance.now();
      editor.view.dispatch(tr);
      times.push(performance.now() - start);
    });
  }
  expect(editor.onText).toHaveBeenCalledTimes(50);
  expect(editor.onRefused).not.toHaveBeenCalled();
  const sorted = times.sort((a, b) => a - b);
  const median = (sorted[24] + sorted[25]) / 2;
  const report = `CHANGELOG Markdown emit: median ${median.toFixed(2)} ms, p95 ${sorted[47].toFixed(2)} ms`;
  console.log(report);
  const evidence = process.env.CONDUIT_MD_LATENCY_EVIDENCE;
  if (evidence) writeFileSync(evidence, `${report}\n`);
  expect(median).toBeLessThan(16);
  editor.onText.mock.calls.forEach(([emitted], index) => {
    const expected = prefix + 'x'.repeat(index + 1) + suffix;
    expect(emitted, `CHANGELOG edit ${index + 1}`).toBe(expected);
  });
}, 30000);

it('block shortcuts select, duplicate, strike, toggle and leave the content', async () => {
  const editor = await mount('one\n\ntwo\n\n- [ ] task');
  await editor.select(2);
  await editor.key('a', { ctrlKey: true });
  expect(editor.view.state.selection.from).toBe(1);
  expect(editor.view.state.selection.to).toBe(4);
  await editor.key('a', { ctrlKey: true });
  expect(editor.view.state.selection).toBeInstanceOf(AllSelection);
  await editor.select(2);
  await editor.key('d', { ctrlKey: true });
  expect(editor.result()).toBe('one\n\none\n\ntwo\n\n- [ ] task');
  await editor.select(2);
  await editor.key('a', { ctrlKey: true });
  await editor.key('S', { ctrlKey: true, shiftKey: true });
  expect(editor.result()).toBe('~~one~~\n\none\n\ntwo\n\n- [ ] task');
  const end = TextSelection.atEnd(editor.view.state.doc);
  await editor.select(end.from);
  await editor.key('Enter', { ctrlKey: true });
  expect(editor.result()).toBe('~~one~~\n\none\n\ntwo\n\n- [x] task');
  editor.view.focus();
  await editor.key('Escape');
  expect(document.activeElement).toBe(
    editor.dom?.closest('.markdown-editor__surface')?.querySelector('.markdown-editor__exit'),
  );
});

it('does not apply shortcuts or input rules during IME composition', async () => {
  const editor = await mount('\\#');
  expect(editor.view.state.doc.firstChild?.type.name).toBe('paragraph');
  vi.spyOn(editor.view, 'composing', 'get').mockReturnValue(true);
  await editor.select(2);
  await editor.key('d', { ctrlKey: true });
  let transformed = false;
  await act(async () => {
    transformed = Boolean(
      editor.view.someProp('handleTextInput', (handler) =>
        handler(editor.view, 2, 2, ' ', () => editor.view.state.tr.insertText(' ')),
      ),
    );
  });
  expect(transformed).toBe(false);
  expect(editor.view.state.doc.childCount).toBe(1);
  expect(editor.onText).not.toHaveBeenCalled();
});

it('pins the loaded source after 120 characters in one undo group', async () => {
  const original = '_first_\n\nbody\n';
  const editor = await mount(original);
  for (let index = 0; index < 120; index += 1) {
    await act(async () =>
      editor.view.dispatch(editor.view.state.tr.insertText('x', 2 + index).setTime(1000 + index)),
    );
  }
  expect(editor.onText).toHaveBeenCalledTimes(120);
  await act(async () => expect(undo(editor.view.state, editor.view.dispatch)).toBe(true));
  expect(editor.result()).toBe(original);
});

it('restores the original on delete and after undoing two separate edits', async () => {
  const original = '_first_\n\nbody\n';
  const editor = await mount(original);
  await act(async () =>
    editor.view.dispatch(editor.view.state.tr.insertText('!', 2).setTime(1000)),
  );
  await act(async () => editor.view.dispatch(editor.view.state.tr.delete(2, 3).setTime(1600)));
  expect(editor.result()).toBe(original);
  await act(async () => expect(undo(editor.view.state, editor.view.dispatch)).toBe(true));
  expect(editor.result()).toBe('*f!irst*\n\nbody\n');
  await act(async () => expect(undo(editor.view.state, editor.view.dispatch)).toBe(true));
  expect(editor.result()).toBe(original);
});

it('duplicates with a distinct identity and keeps the original preceding gap', async () => {
  const editor = await mount('one\n\n\n\ntwo\n\n\n\nthree\n');
  const pos = editor.view.state.doc.child(0).nodeSize + 1;
  await editor.select(pos);
  const original = editor.view.state.doc.child(1);
  await editor.key('d', { ctrlKey: true });
  expect(editor.view.state.doc.child(2)).not.toBe(original);
  const end = TextSelection.atEnd(editor.view.state.doc).from;
  await act(async () => editor.view.dispatch(editor.view.state.tr.insertText('!', end)));
  expect(editor.result()).toBe('one\n\n\n\ntwo\n\ntwo\n\nthree!\n');
});

it('emits an empty list item on Enter at the end of the list', async () => {
  const editor = await mount('- a\n- b\n');
  await editor.select(TextSelection.atEnd(editor.view.state.doc).from);
  await editor.key('Enter');
  expect(editor.onRefused).not.toHaveBeenCalled();
  expect(editor.result()).toBe('- a\n- b\n- \n');
  expect(editor.view.state.doc.lastChild?.lastChild?.attrs.spread).toBe(false);
});

it('refuses a raw block whose written shape would be a definition', async () => {
  const editor = await mount('<!-- original -->');
  const node = editor.view.state.schema.nodes.md_raw_block.create({
    value: '[ref]: /target',
    shape: 'html',
  });
  await act(async () =>
    editor.view.dispatch(
      editor.view.state.tr.replaceWith(0, editor.view.state.doc.content.size, node),
    ),
  );
  expect(editor.onText).not.toHaveBeenCalled();
  expect(editor.onRefused).toHaveBeenCalledWith('parse-back mismatch', '[ref]: /target');
});

it('shows the literal reference after deleting its definition', async () => {
  const editor = await mount('A [text][ref].\n\n[ref]: https://example.com\n');
  expect(editor.dom?.querySelector('a[href="https://example.com"]')?.textContent).toBe('text');
  const end = editor.view.state.doc.content.size;
  const start = editor.view.state.doc.firstChild?.nodeSize ?? 0;
  await act(async () => editor.view.dispatch(editor.view.state.tr.delete(start, end)));
  expect(editor.result()).toBe('A [text][ref].\n');
  expect(editor.dom?.textContent).toBe('A [text][ref].');
});

it('looks up source lines on demand after a multiline edit', async () => {
  const editor = await mount('# Title\r\n\r\nfirst\r\n\r\nlast\r\n');
  const heading = editor.dom?.querySelector('h1') ?? null;
  const last = editor.dom?.lastElementChild ?? null;
  expect(editor.ref.current?.elementForLine?.(1)).toBe(heading);
  expect(editor.ref.current?.elementForLine?.(5)).toBe(last);
  expect(editor.ref.current?.lineForElement?.(last?.firstChild ?? document.body)).toBe(5);
  const first = editor.view.state.doc.child(0).nodeSize + 3;
  await editor.select(first);
  await editor.key('Enter');
  expect(editor.ref.current?.elementForLine?.(7)?.textContent).toBe('last');
  expect(editor.ref.current?.lineForElement?.(document.body)).toBeNull();
});

it('typing right after moving a block is a separate undo step', async () => {
  const editor = await mount('one\n\ntwo\n');
  await editor.select(editor.view.state.doc.child(0).nodeSize + 1);
  await editor.key('ArrowUp', { ctrlKey: true, shiftKey: true });
  await act(async () => editor.view.dispatch(editor.view.state.tr.insertText('!', 2)));
  expect(editor.result()).toBe('t!wo\n\none\n');
  await act(async () => expect(undo(editor.view.state, editor.view.dispatch)).toBe(true));
  expect(editor.result()).toBe('two\n\none\n');
});

it('maps heading decorations for prose edits and rebuilds IDs on heading edits', async () => {
  const editor = await mount('# Same\n\nprose\n\n# Same');
  const slug = vi.spyOn(SlugFactory.prototype, 'slug');
  const prose = editor.view.state.doc.firstChild?.nodeSize ?? 0;
  await act(async () => editor.view.dispatch(editor.view.state.tr.insertText('!', prose + 2)));
  expect(slug).not.toHaveBeenCalled();
  expect([...(editor.dom?.querySelectorAll('h1') ?? [])].map((heading) => heading.id)).toEqual([
    'same',
    'same-1',
  ]);
  await act(async () => editor.view.dispatch(editor.view.state.tr.insertText('x', 2)));
  expect(slug).toHaveBeenCalledTimes(2);
  expect([...(editor.dom?.querySelectorAll('h1') ?? [])].map((heading) => heading.id)).toEqual([
    'sxame',
    'same',
  ]);
});

it('keeps an alert when a distant definition for its literal marker is deleted', async () => {
  const text = '> [!NOTE]\n> Body\n\nGap one\n\nGap two\n\n[!NOTE]: /target\n';
  const editor = await mount(text);
  expect(editor.dom?.querySelector('.markdown-alert-note p')?.textContent).toBe('Body');
  const end = editor.view.state.doc.content.size;
  const definition = editor.view.state.doc.lastChild;
  expect(definition?.type.name).toBe('md_raw_block');
  if (!definition) return;
  await act(async () =>
    editor.view.dispatch(editor.view.state.tr.delete(end - definition.nodeSize, end)),
  );
  expect(editor.result()).toBe('> [!NOTE]\n> Body\n\nGap one\n\nGap two\n');
  expect(editor.dom?.querySelector('.markdown-alert-note p')?.textContent).toBe('Body');
});

it('writes edits to both fixture alerts with literal markers', async () => {
  const editor = await mount(fixture);
  let positions: number[] = [];
  editor.view.state.doc.forEach((node, pos) => {
    if (node.type.name === 'md_alert') positions.push(pos);
  });
  expect(positions).toHaveLength(2);
  await act(async () =>
    editor.view.dispatch(editor.view.state.tr.insertText('Z', positions[0] + 3)),
  );
  positions = [];
  editor.view.state.doc.forEach((node, pos) => {
    if (node.type.name === 'md_alert') positions.push(pos);
  });
  await act(async () =>
    editor.view.dispatch(editor.view.state.tr.insertText('Z', positions[1] + 3)),
  );
  expect(editor.onRefused).not.toHaveBeenCalled();
  expect(editor.result()).toBe(
    fixture
      .replace('An alert note.', 'AZn alert note.')
      .replace('An alert warning.', 'AZn alert warning.'),
  );
});

it('keeps an edited inline alert body on the marker line', async () => {
  const editor = await mount('> [!TIP] inline body\n');
  const paragraph = editor.view.state.doc.firstChild?.firstChild;
  expect(paragraph).toBeTruthy();
  const pastIndent = /^ +/.exec(paragraph?.textContent ?? '')?.[0].length ?? 0;
  await act(async () => editor.view.dispatch(editor.view.state.tr.insertText('Z', 2 + pastIndent)));
  expect(editor.onRefused).not.toHaveBeenCalled();
  expect(editor.result()).toBe('> [!TIP] Zinline body\n');
});

it('renumbers footnotes as references move and disappear', async () => {
  const editor = await mount('First[^a].\n\nSecond[^b].\n\n[^a]: alpha\n\n[^b]: beta\n');
  const refs = () =>
    Array.from(
      editor.dom?.querySelectorAll('p > span > sup a') ?? [],
      (anchor) => anchor.textContent,
    );
  expect(refs()).toEqual(['1', '2']);
  await editor.select(editor.view.state.doc.child(0).nodeSize + 1);
  await editor.key('ArrowUp', { ctrlKey: true, shiftKey: true });
  expect(refs()).toEqual(['1', '2']);
  expect(editor.dom?.querySelector('#markdown-editor-footnote-1')?.textContent).toContain('beta');
  const size = editor.view.state.doc.firstChild?.nodeSize ?? 0;
  await act(async () => editor.view.dispatch(editor.view.state.tr.delete(0, size)));
  expect(refs()).toEqual(['1']);
  expect(editor.dom?.querySelector('#markdown-editor-footnote-1')?.textContent).toContain('alpha');
  expect(editor.dom?.textContent).not.toContain('beta');
  await editor.select(2);
  await editor.key('d', { ctrlKey: true });
  expect(refs()).toEqual(['1', '1']);
  expect(
    editor.dom?.querySelectorAll('#markdown-editor-footnote-1 [data-footnote-backref]'),
  ).toHaveLength(2);
});

it('creates a tight outer item when Enter lifts an empty nested item', async () => {
  const editor = await mount('- parent\n  - child\n  - \n');
  await editor.select(TextSelection.atEnd(editor.view.state.doc).from);
  await editor.key('Enter');
  expect(editor.onRefused).not.toHaveBeenCalled();
  expect(editor.result()).toBe('- parent\n  - child\n- \n');
  expect(editor.view.state.doc.firstChild?.lastChild?.attrs.spread).toBe(false);
});

it.each([
  ['- a\n- b\n  - c\n', 'b'],
  ['- a\n  - c\n- d\n', 'a'],
])('saves an Enter split before an existing nested list in %j', async (source, body) => {
  const editor = await mount(source);
  let endOfBody: number | undefined;
  editor.view.state.doc.descendants((node, pos) => {
    if (node.type.name === 'paragraph' && node.textContent === body) {
      endOfBody = pos + node.nodeSize - 1;
    }
  });
  expect(endOfBody).toBeDefined();
  if (endOfBody === undefined) return;
  await editor.select(endOfBody);
  await editor.key('Enter');
  expect(editor.onRefused).not.toHaveBeenCalled();
  expect(editor.result()).toContain('\n  - c\n');
  expect(splitMarkdown(editor.result() ?? '')[0]?.items).toHaveLength(3);

  if (body === 'b') {
    await act(async () => editor.view.dispatch(editor.view.state.tr.insertText('x')));
    expect(editor.onRefused).not.toHaveBeenCalled();
    expect(editor.result()).toBe('- a\n- b\n- x\n  - c\n');
  }
});

it('handles both frontmatter move keys without dispatching a transaction', async () => {
  const editor = await mount('---\ntitle: Test\n---\n\nFirst\n');
  const { view } = editor;
  await editor.select(view.state.doc.child(0).nodeSize + 1);
  const dispatch = vi.spyOn(view, 'dispatch');
  const move = async (key: string) => {
    const event = new KeyboardEvent('keydown', { key, ctrlKey: true, shiftKey: true });
    await act(async () => {
      expect(view.someProp('handleKeyDown', (handler) => handler(view, event))).toBe(true);
    });
    expect(dispatch).not.toHaveBeenCalled();
  };
  await move('ArrowUp');

  await act(async () =>
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, 0))),
  );
  dispatch.mockClear();
  await move('ArrowDown');
  expect(editor.onText).not.toHaveBeenCalled();
  expect(editor.onRefused).not.toHaveBeenCalled();
});
